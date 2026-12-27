/*
 * A small certificate authority for the OpenVPN server.
 *
 *   zentra-cert ca    <ca.key> <ca.crt> <name> <days>
 *   zentra-cert issue <ca.key> <ca.crt> <new.key> <new.crt> <name> server|client <days>
 *
 * Keys are EC P-256, certificates X.509 v3 with SHA-256. Key files are only
 * readable by root. Nothing is written unless everything worked, and an
 * existing file is never replaced.
 *
 * Licensed to the public under the Apache License 2.0.
 */
#include <errno.h>
#include <fcntl.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/random.h>
#include <time.h>
#include <unistd.h>

#include <mbedtls/asn1.h>
#include <mbedtls/ecp.h>
#include <mbedtls/error.h>
#include <mbedtls/oid.h>
#include <mbedtls/pk.h>
#include <mbedtls/platform_util.h>
#include <mbedtls/x509_crt.h>

/* a device whose clock is a little behind still accepts a new certificate */
#define BACKDATE (24 * 60 * 60)
#define DAY (24 * 60 * 60)
#define SERIAL_LEN 16

static int rng(void *ctx, unsigned char *out, size_t len)
{
	while (len) {
		ssize_t n = getrandom(out, len, 0);

		if (n < 0 && errno == EINTR)
			continue;
		if (n <= 0)
			return MBEDTLS_ERR_ECP_RANDOM_FAILED;
		out += n;
		len -= n;
	}

	return 0;
}

static int fail(const char *what, int err)
{
	fprintf(stderr, "zentra-cert: %s (-0x%04x)\n", what, (unsigned int)-err);
	return 1;
}

/* the name goes into "CN=<name>": only characters that need no escaping */
static bool valid_name(const char *s)
{
	size_t n = strlen(s);

	return n > 0 && n <= 64 &&
		strspn(s, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 ._-") == n &&
		s[0] != ' ' && s[n - 1] != ' ';
}

static int save(const char *path, const unsigned char *text, mode_t mode)
{
	size_t len = strlen((const char *)text);
	int fd = open(path, O_WRONLY | O_CREAT | O_EXCL, mode);
	bool ok;

	if (fd < 0) {
		fprintf(stderr, "zentra-cert: %s: %s\n", path, strerror(errno));
		return 1;
	}

	ok = write(fd, text, len) == (ssize_t)len && fsync(fd) == 0;
	ok = close(fd) == 0 && ok;
	if (!ok) {
		fprintf(stderr, "zentra-cert: %s: could not be written\n", path);
		unlink(path);
	}

	return ok ? 0 : 1;
}

static int make(const char *cakey, const char *cacrt, const char *newkey, const char *newcrt,
		const char *name, const char *role, long days)
{
	static unsigned char keypem[4096], crtpem[8192];
	bool ca = !role, server = role && !strcmp(role, "server");
	mbedtls_asn1_sequence usage = { 0 };
	mbedtls_pk_context key, signer;
	mbedtls_x509write_cert crt;
	mbedtls_x509_crt issuer;
	unsigned char serial[SERIAL_LEN];
	char subject[80], signername[128] = "", from[16], to[16], last[32];
	time_t start = time(NULL) - BACKDATE, end = start + BACKDATE + (time_t)days * DAY;
	int r, rc = 1;

	mbedtls_pk_init(&key);
	mbedtls_pk_init(&signer);
	mbedtls_x509_crt_init(&issuer);
	mbedtls_x509write_crt_init(&crt);

	snprintf(subject, sizeof(subject), "CN=%s", name);
	strftime(from, sizeof(from), "%Y%m%d%H%M%S", gmtime(&start));
	strftime(to, sizeof(to), "%Y%m%d%H%M%S", gmtime(&end));

	if ((r = mbedtls_pk_setup(&key, mbedtls_pk_info_from_type(MBEDTLS_PK_ECKEY))) ||
	    (r = mbedtls_ecp_gen_key(MBEDTLS_ECP_DP_SECP256R1, mbedtls_pk_ec(key), rng, NULL)) ||
	    (r = mbedtls_pk_write_key_pem(&key, keypem, sizeof(keypem)))) {
		fail("the key could not be made", r);
		goto out;
	}

	if (!ca) {
		if ((r = mbedtls_pk_parse_keyfile(&signer, cakey, NULL, rng, NULL)) ||
		    (r = mbedtls_x509_crt_parse_file(&issuer, cacrt)) ||
		    (r = mbedtls_pk_check_pair(&issuer.pk, &signer, rng, NULL))) {
			fail("the authority could not be read", r);
			goto out;
		}
		/* never valid for longer than the authority */
		if ((r = mbedtls_x509_dn_gets(signername, sizeof(signername), &issuer.subject)) < 0) {
			fail("the authority has no usable name", r);
			goto out;
		}
		snprintf(last, sizeof(last), "%04d%02d%02d%02d%02d%02d", issuer.valid_to.year, issuer.valid_to.mon,
			 issuer.valid_to.day, issuer.valid_to.hour, issuer.valid_to.min, issuer.valid_to.sec);
		if (strcmp(last, to) < 0)
			snprintf(to, sizeof(to), "%.14s", last);
	}

	if (rng(NULL, serial, sizeof(serial)))
		goto out;
	serial[0] = (serial[0] & 0x7f) | 0x40;

	mbedtls_x509write_crt_set_version(&crt, MBEDTLS_X509_CRT_VERSION_3);
	mbedtls_x509write_crt_set_md_alg(&crt, MBEDTLS_MD_SHA256);
	mbedtls_x509write_crt_set_subject_key(&crt, &key);
	mbedtls_x509write_crt_set_issuer_key(&crt, ca ? &key : &signer);

	usage.buf.tag = MBEDTLS_ASN1_OID;
	if (server) {
		usage.buf.p = (unsigned char *)MBEDTLS_OID_SERVER_AUTH;
		usage.buf.len = MBEDTLS_OID_SIZE(MBEDTLS_OID_SERVER_AUTH);
	} else {
		usage.buf.p = (unsigned char *)MBEDTLS_OID_CLIENT_AUTH;
		usage.buf.len = MBEDTLS_OID_SIZE(MBEDTLS_OID_CLIENT_AUTH);
	}

	if ((r = mbedtls_x509write_crt_set_serial_raw(&crt, serial, sizeof(serial))) ||
	    (r = mbedtls_x509write_crt_set_validity(&crt, from, to)) ||
	    (r = mbedtls_x509write_crt_set_subject_name(&crt, subject)) ||
	    (r = mbedtls_x509write_crt_set_issuer_name(&crt, ca ? subject : signername)) ||
	    (r = mbedtls_x509write_crt_set_basic_constraints(&crt, ca, ca ? 0 : -1)) ||
	    (r = mbedtls_x509write_crt_set_subject_key_identifier(&crt)) ||
	    (r = mbedtls_x509write_crt_set_authority_key_identifier(&crt)) ||
	    (r = mbedtls_x509write_crt_set_key_usage(&crt, ca ? MBEDTLS_X509_KU_KEY_CERT_SIGN | MBEDTLS_X509_KU_CRL_SIGN
							      : MBEDTLS_X509_KU_DIGITAL_SIGNATURE)) ||
	    (!ca && (r = mbedtls_x509write_crt_set_ext_key_usage(&crt, &usage)))) {
		fail("the certificate could not be filled in", r);
		goto out;
	}

	if ((r = mbedtls_x509write_crt_pem(&crt, crtpem, sizeof(crtpem), rng, NULL))) {
		fail("the certificate could not be signed", r);
		goto out;
	}

	if (save(newkey, keypem, 0600))
		goto out;
	if (save(newcrt, crtpem, 0644)) {
		unlink(newkey);
		goto out;
	}
	rc = 0;
out:
	mbedtls_platform_zeroize(keypem, sizeof(keypem));
	mbedtls_x509write_crt_free(&crt);
	mbedtls_x509_crt_free(&issuer);
	mbedtls_pk_free(&signer);
	mbedtls_pk_free(&key);

	return rc;
}

static long days_of(const char *s)
{
	char *end;
	long n = strtol(s, &end, 10);

	return *s && !*end && n >= 1 && n <= 7300 ? n : 0;
}

int main(int argc, char **argv)
{
	if (argc == 6 && !strcmp(argv[1], "ca") && valid_name(argv[4]) && days_of(argv[5]))
		return make(NULL, NULL, argv[2], argv[3], argv[4], NULL, days_of(argv[5]));

	if (argc == 9 && !strcmp(argv[1], "issue") && valid_name(argv[6]) &&
	    (!strcmp(argv[7], "server") || !strcmp(argv[7], "client")) && days_of(argv[8]))
		return make(argv[2], argv[3], argv[4], argv[5], argv[6], argv[7], days_of(argv[8]));

	fprintf(stderr,
		"Usage: zentra-cert ca <ca.key> <ca.crt> <name> <days>\n"
		"       zentra-cert issue <ca.key> <ca.crt> <new.key> <new.crt> <name> server|client <days>\n");
	return 2;
}
