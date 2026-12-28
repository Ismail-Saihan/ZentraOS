/*
 * zentra-cloud-link: the router's one outgoing connection to the ZentraOS
 * Cloud relay. It only carries text: each request is handed to the handler on
 * its standard input, and what the handler prints is sent back. What may be
 * asked is decided by the handler alone.
 *   zentra-cloud-link HOST KEYFILE HANDLER
 */
#include <libwebsockets.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define MAX_IN (16 * 1024)
#define MAX_OUT (1024 * 1024)
#define PING_S 60
#define DEAD_S 200
/* the longest base wait before connecting again; with the jitter up to twice this */
#define WAIT_MAX 30

static const char *handler;
static char auth[200];
static char in[MAX_IN + 1];
static size_t in_len;
static unsigned char out[LWS_PRE + MAX_OUT];
static size_t out_len;
static int want_ping, up, down;
static time_t heard;

/* the handler's answer to one request, into the send buffer */
static void answer(void)
{
	int to[2], from[2], status, sent;
	ssize_t n;
	pid_t pid;

	out_len = 0;
	if (pipe(to))
		return;
	if (pipe(from)) {
		close(to[0]);
		close(to[1]);
		return;
	}
	pid = fork();
	if (pid == 0) {
		dup2(to[0], 0);
		dup2(from[1], 1);
		close(to[0]);
		close(to[1]);
		close(from[0]);
		close(from[1]);
		alarm(10);
		execl(handler, handler, (char *)NULL);
		_exit(127);
	}
	close(to[0]);
	close(from[1]);
	/* smaller than a pipe's buffer: this cannot block */
	sent = pid > 0 && write(to[1], in, in_len) == (ssize_t)in_len;
	close(to[1]);
	while (sent && out_len < MAX_OUT && (n = read(from[0], out + LWS_PRE + out_len, MAX_OUT - out_len)) > 0)
		out_len += n;
	close(from[0]);
	if (pid > 0)
		waitpid(pid, &status, 0);
	if (out_len >= MAX_OUT)
		out_len = 0;
}

static int callback(struct lws *wsi, enum lws_callback_reasons reason, void *user, void *data, size_t len)
{
	switch (reason) {
	case LWS_CALLBACK_CLIENT_APPEND_HANDSHAKE_HEADER: {
		unsigned char **p = (unsigned char **)data, *end = *p + len;

		if (lws_add_http_header_by_name(wsi, (const unsigned char *)"authorization:",
				(const unsigned char *)auth, strlen(auth), p, end))
			return -1;
		break;
	}
	case LWS_CALLBACK_CLIENT_ESTABLISHED:
		up = 1;
		heard = time(NULL);
		in_len = out_len = 0;
		lwsl_user("connected\n");
		lws_set_timer_usecs(wsi, PING_S * LWS_USEC_PER_SEC);
		break;
	case LWS_CALLBACK_TIMER:
		if (time(NULL) - heard > DEAD_S)
			return -1;
		want_ping = 1;
		lws_callback_on_writable(wsi);
		lws_set_timer_usecs(wsi, PING_S * LWS_USEC_PER_SEC);
		break;
	case LWS_CALLBACK_CLIENT_RECEIVE:
		heard = time(NULL);
		if (lws_is_first_fragment(wsi))
			in_len = 0;
		if (in_len + len > MAX_IN)
			return -1;
		memcpy(in + in_len, data, len);
		in_len += len;
		if (!lws_is_final_fragment(wsi) || lws_remaining_packet_payload(wsi))
			break;
		in[in_len] = 0;
		if (strcmp(in, "pong")) {
			/* one at a time: stop reading until this answer is out */
			lws_rx_flow_control(wsi, 0);
			answer();
			if (out_len)
				lws_callback_on_writable(wsi);
			else
				lws_rx_flow_control(wsi, 1);
		}
		break;
	case LWS_CALLBACK_CLIENT_WRITEABLE:
		if (out_len) {
			if (lws_write(wsi, out + LWS_PRE, out_len, LWS_WRITE_TEXT) < (int)out_len)
				return -1;
			out_len = 0;
			lws_rx_flow_control(wsi, 1);
			if (want_ping)
				lws_callback_on_writable(wsi);
		} else if (want_ping) {
			unsigned char ping[LWS_PRE + 4];

			memcpy(ping + LWS_PRE, "ping", 4);
			want_ping = 0;
			if (lws_write(wsi, ping + LWS_PRE, 4, LWS_WRITE_TEXT) < 4)
				return -1;
		}
		break;
	case LWS_CALLBACK_CLIENT_CONNECTION_ERROR:
		lwsl_user("no connection: %s\n", data ? (char *)data : "?");
		down = 1;
		break;
	case LWS_CALLBACK_CLIENT_CLOSED:
		lwsl_user("closed\n");
		down = 1;
		break;
	default:
		break;
	}
	return lws_callback_http_dummy(wsi, reason, user, data, len);
}

static const struct lws_protocols protocols[] = {
	{ "zentra", callback, 0, 4096, 0, NULL, 0 },
	LWS_PROTOCOL_LIST_TERM
};

static int read_key(const char *path)
{
	char key[128] = "";
	FILE *f = fopen(path, "r");

	if (!f)
		return 0;
	if (!fgets(key, sizeof(key), f))
		key[0] = 0;
	fclose(f);
	key[strcspn(key, "\r\n")] = 0;
	snprintf(auth, sizeof(auth), "Bearer %s", key);
	return strlen(key) >= 32;
}

int main(int argc, char **argv)
{
	struct lws_context_creation_info info = { 0 };
	struct lws_client_connect_info cc = { 0 };
	struct lws_context *context;
	int wait = 2;

	if (argc != 4 || !read_key(argv[2])) {
		fprintf(stderr, "usage: zentra-cloud-link HOST KEYFILE HANDLER\n");
		return 2;
	}
	handler = argv[3];
	signal(SIGPIPE, SIG_IGN);
	srand(time(NULL) ^ getpid());
	lws_set_log_level(LLL_ERR | LLL_USER, NULL);

	info.port = CONTEXT_PORT_NO_LISTEN;
	info.protocols = protocols;
	info.options = LWS_SERVER_OPTION_DO_SSL_GLOBAL_INIT;
	/* the server's certificate is always checked against these */
	info.client_ssl_ca_filepath = "/etc/ssl/certs/ca-certificates.crt";
	context = lws_create_context(&info);
	if (!context)
		return 1;

	cc.context = context;
	cc.address = cc.host = cc.origin = argv[1];
	cc.port = 443;
	cc.path = "/agent";
	cc.ssl_connection = LCCSCF_USE_SSL;
	cc.local_protocol_name = protocols[0].name;

	for (;;) {
		time_t since = time(NULL);

		up = down = 0;
		if (!lws_client_connect_via_info(&cc))
			down = 1;
		while (!down && lws_service(context, 0) >= 0)
			;
		/* a link that lasted starts over; a refused one waits longer */
		if (up && time(NULL) - since > 60)
			wait = 2;
		sleep(wait + rand() % (wait + 1));
		wait = wait * 2 < WAIT_MAX ? wait * 2 : WAIT_MAX;
	}
}
