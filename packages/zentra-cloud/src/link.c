/*
 * zentra-cloud-link: the router's one outgoing connection to the ZentraOS
 * Cloud relay. It only carries text: each request is handed to the handler on
 * its standard input, and what the handler prints is sent back. What may be
 * asked is decided by the handler alone, and so is who the router says it is:
 * "HANDLER hello" prints the headers to connect with and, for a router waiting
 * to be adopted, the seconds after which to connect again with a new code.
 *   zentra-cloud-link HOST HANDLER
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
/* a server that refuses (400, 401) or asks to wait (429) is left longer */
#define REFUSED_MAX 300
#define HEADERS 8
/* the handler's exit status (identity.uc) */
#define EXIT_RECONNECT 3
#define EXIT_ADOPTED 4
/* send the answer, then connect anew */
#define EXIT_RENEW 5
/* only a test build talks to another port or trusts another certificate */
#ifndef ZC_PORT
#define ZC_PORT 443
#endif
#ifndef ZC_CA
#define ZC_CA "/etc/ssl/certs/ca-certificates.crt"
#endif

static const char *handler;
static char greeting[2048];
static struct { char *name, *value; } header[HEADERS];
static int headers, again;
/* close once the answer in out has left */
static int renew;
/* the HTTP status of a connection that was not let in */
static unsigned int refusal;
/* when to connect again with a new code, on the steady clock; 0: never */
static time_t deadline, pinged;
static char in[MAX_IN + 1];
static size_t in_len;
static unsigned char out[LWS_PRE + MAX_OUT];
static size_t out_len;
static int want_ping, up, down;
static time_t heard;

/* a clock the router's time setting does not move */
static time_t now(void)
{
	struct timespec t;

	clock_gettime(CLOCK_MONOTONIC, &t);
	return t.tv_sec;
}

/* run the handler with the text on its input; its output goes to buf, its
   length to *got (0 when it did not fit). Returns its exit status, -1 if none. */
static int run(const char *event, const char *text, size_t len, void *buf, size_t max, size_t *got)
{
	int to[2], from[2], status = 0, sent;
	ssize_t n;
	pid_t pid;

	*got = 0;
	if (pipe(to))
		return -1;
	if (pipe(from)) {
		close(to[0]);
		close(to[1]);
		return -1;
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
		execl(handler, handler, event, (char *)NULL);
		_exit(127);
	}
	close(to[0]);
	close(from[1]);
	/* smaller than a pipe's buffer: this cannot block */
	sent = pid > 0 && write(to[1], text, len) == (ssize_t)len;
	close(to[1]);
	while (sent && *got < max && (n = read(from[0], (char *)buf + *got, max - *got)) > 0)
		*got += n;
	close(from[0]);
	if (*got >= max)
		*got = 0;
	if (pid <= 0 || waitpid(pid, &status, 0) != pid || !WIFEXITED(status))
		return -1;
	return WEXITSTATUS(status);
}

/* a note to the handler that wants no answer */
static void note(const char *event)
{
	char none[16];
	size_t got;

	run(event, "", 0, none, sizeof(none), &got);
}

/* the headers of the next connection: lines of "name: value" */
static int hello(void)
{
	char *line, *next, *value;
	long seconds = 0;
	size_t got;

	headers = 0;
	if (run("hello", "", 0, greeting, sizeof(greeting) - 1, &got) || !got)
		return 0;
	greeting[got] = 0;
	for (line = strtok_r(greeting, "\n", &next); line; line = strtok_r(NULL, "\n", &next)) {
		value = strstr(line, ": ");
		if (!value)
			continue;
		if (!strncmp(line, "deadline:", 9)) {
			seconds = atol(value + 2);
		} else if (headers < HEADERS) {
			/* libwebsockets wants the name with its colon */
			*value = 0;
			header[headers].value = value + 2;
			header[headers].name = malloc(strlen(line) + 2);
			if (!header[headers].name)
				return 0;
			sprintf(header[headers].name, "%s:", line);
			headers++;
		}
	}
	deadline = seconds > 0 ? now() + seconds : 0;
	return headers > 0;
}

static void forget_headers(void)
{
	while (headers > 0)
		free(header[--headers].name);
}

/* wake for the next ping, or earlier when the code runs out */
static void set_timer(struct lws *wsi)
{
	long next = pinged + PING_S - now();

	if (deadline && deadline - now() < next)
		next = deadline - now();
	lws_set_timer_usecs(wsi, (next < 1 ? 1 : next) * LWS_USEC_PER_SEC);
}

static int callback(struct lws *wsi, enum lws_callback_reasons reason, void *user, void *data, size_t len)
{
	switch (reason) {
	case LWS_CALLBACK_CLIENT_APPEND_HANDSHAKE_HEADER: {
		unsigned char **p = (unsigned char **)data, *end = *p + len;
		int i;

		for (i = 0; i < headers; i++)
			if (lws_add_http_header_by_name(wsi, (const unsigned char *)header[i].name,
					(const unsigned char *)header[i].value, strlen(header[i].value), p, end))
				return -1;
		break;
	}
	case LWS_CALLBACK_CLIENT_ESTABLISHED:
		up = 1;
		heard = time(NULL);
		in_len = out_len = 0;
		renew = 0;
		lwsl_user("connected\n");
		note("up");
		pinged = now();
		set_timer(wsi);
		break;
	case LWS_CALLBACK_TIMER:
		if (time(NULL) - heard > DEAD_S)
			return -1;
		if (deadline && now() >= deadline) {
			again = 1;
			return -1;
		}
		if (now() - pinged >= PING_S) {
			pinged = now();
			want_ping = 1;
			lws_callback_on_writable(wsi);
		}
		set_timer(wsi);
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
			switch (run(NULL, in, in_len, out + LWS_PRE, MAX_OUT, &out_len)) {
			case EXIT_RECONNECT:
				again = 1;
				return -1;
			case EXIT_ADOPTED:
				deadline = 0;
				break;
			case EXIT_RENEW:
				renew = 1;
				break;
			}
			if (out_len || renew)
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
			if (renew) {
				/* this is called again once nothing is left to send */
				lws_callback_on_writable(wsi);
				break;
			}
			lws_rx_flow_control(wsi, 1);
			if (want_ping)
				lws_callback_on_writable(wsi);
		} else if (renew) {
			again = 1;
			return -1;
		} else if (want_ping) {
			unsigned char ping[LWS_PRE + 4];

			memcpy(ping + LWS_PRE, "ping", 4);
			want_ping = 0;
			if (lws_write(wsi, ping + LWS_PRE, 4, LWS_WRITE_TEXT) < 4)
				return -1;
		}
		break;
	case LWS_CALLBACK_CLIENT_CONNECTION_ERROR:
		refusal = lws_http_client_http_response(wsi);
		lwsl_user("no connection: %s (%u)\n", data ? (char *)data : "?", refusal);
		down = 1;
		lws_cancel_service(lws_get_context(wsi));
		break;
	case LWS_CALLBACK_CLIENT_CLOSED:
		lwsl_user("closed\n");
		down = 1;
		/* or lws_service sleeps on, with nothing left to wake it */
		lws_cancel_service(lws_get_context(wsi));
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

int main(int argc, char **argv)
{
	struct lws_context_creation_info info = { 0 };
	struct lws_client_connect_info cc = { 0 };
	struct lws_context *context;
	int wait = 2;

	if (argc != 3) {
		fprintf(stderr, "usage: zentra-cloud-link HOST HANDLER\n");
		return 2;
	}
	handler = argv[2];
	signal(SIGPIPE, SIG_IGN);
	srand(time(NULL) ^ getpid());
	lws_set_log_level(LLL_ERR | LLL_USER, NULL);

	info.port = CONTEXT_PORT_NO_LISTEN;
	info.protocols = protocols;
	info.options = LWS_SERVER_OPTION_DO_SSL_GLOBAL_INIT;
	/* the server's certificate is always checked against these */
	info.client_ssl_ca_filepath = ZC_CA;
	context = lws_create_context(&info);
	if (!context)
		return 1;

	cc.context = context;
	cc.address = cc.host = cc.origin = argv[1];
	cc.port = ZC_PORT;
	cc.path = "/agent";
	cc.ssl_connection = LCCSCF_USE_SSL;
	cc.local_protocol_name = protocols[0].name;

	for (;;) {
		time_t since = time(NULL);

		up = down = again = 0;
		refusal = 0;
		if (!hello()) {
			lwsl_user("cannot prepare the connection\n");
			down = 1;
		} else if (!lws_client_connect_via_info(&cc)) {
			down = 1;
		}
		while (!down && lws_service(context, 0) >= 0)
			;
		forget_headers();
		note(refusal == 400 || refusal == 401 ? "refused" : refusal == 429 ? "busy" : "down");
		/* a new code, or a router just removed: connect again at once */
		if (again) {
			sleep(1);
			continue;
		}
		/* a link that lasted starts over; a refused one waits longer */
		if (up && time(NULL) - since > 60)
			wait = 2;
		if (refusal == 400 || refusal == 401 || refusal == 429) {
			wait = wait < WAIT_MAX ? WAIT_MAX : wait * 2 < REFUSED_MAX ? wait * 2 : REFUSED_MAX;
		} else if (wait > WAIT_MAX) {
			wait = WAIT_MAX;
		}
		sleep(wait + rand() % (wait + 1));
		wait = wait * 2 < WAIT_MAX ? wait * 2 : refusal ? wait : WAIT_MAX;
	}
}
