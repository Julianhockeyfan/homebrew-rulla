/* net.c - Rulla at home: HTTP over TCP, one connection per request, all on one thread.
 *
 * GET /api/car gives everything the page shows; a POST switches something and gives the same back. A POST is sent once and never
 * again: a door that opens a minute late, because the car has come back into the Wi-Fi, is worse than one that does not open.
 * The way through the unit's firewall (try_to, open_to) is SensusAndroidAutoPlus's. */
#include "unit.h"

#define FIONBIO 0x8004667Eu
#define NONE 0xFFFFFFFFu
#define EVERY 3000                                     /* ms between two questions */
#define CONNECT 2500
#define ANSWER 9000                                    /* the server answers after 1 s, unless it is busy */
#define STALE 10000                                    /* a wish this old is no longer sent */
#define JOBS 8
typedef struct { u32 count, s[64]; } set;
typedef struct { WORD family, port; u32 ip; u32 zero[2]; } address;
static struct {
  int tried, ok;
  int (*startup)(WORD, void *), (*error)(void);
  u32 (*socket)(int, int, int);
  int (*connect)(u32, const void *, int), (*send)(u32, const void *, int, int), (*recv)(u32, void *, int, int), (*close)(u32);
  int (*select)(int, set *, set *, set *, const long *), (*ioctl)(u32, long, u32 *), (*get_option)(u32, int, int, void *, int *);
} n;

typedef struct { u32 at; char path[PATH_MOST]; char body[PATCH_MOST]; } job;
static job jobs[JOBS];
static unsigned job_in, job_out;
static lock lk;
static HANDLE wake;
static volatile int visible, again;
static int unread;                                     /* the reply is an error the page has not fetched yet */
static net_news said = { .link = -1 };                 /* what net_take hands out; -1: the first word is news, whatever it is */
static char state[BODY_MOST + 1], answer[BODY_MOST + 4096];
static u32 state_len;

static void load(void)
{
  static u8 data[1024];
  if (n.tried) return;
  n.tried = 1;
  HANDLE w = dll_load("ws2.dll");
  n.startup = dll_function(w, "WSAStartup"); n.error = dll_function(w, "WSAGetLastError"); n.socket = dll_function(w, "socket"); n.connect = dll_function(w, "connect");
  n.send = dll_function(w, "send"); n.recv = dll_function(w, "recv"); n.close = dll_function(w, "closesocket"); n.select = dll_function(w, "select");
  n.ioctl = dll_function(w, "ioctlsocket"); n.get_option = dll_function(w, "getsockopt");
  if (!n.startup || !n.error || !n.socket || !n.connect || !n.send || !n.recv || !n.close || !n.select || !n.ioctl || !n.get_option) return;
  int e = n.startup(0x0202, data);
  LOG("[net] the network is ready: %d (0 is good)", e);
  n.ok = !e;
}

static int ready_to(u32 s, int write, u32 ms)          /* 1 ready, 0 not yet, -1 error */
{
  static set a, bad;                                   /* this file's thread only */
  a.count = bad.count = 1; a.s[0] = bad.s[0] = s;
  long t[2] = { (long)(ms / 1000), (long)(ms % 1000 * 1000) };
  int r = n.select(0, write ? 0 : &a, write ? &a : 0, &bad, t);
  return r < 0 || (r && !a.count) ? -1 : r > 0;
}

static u32 try_to(u32 ip, int port, int *why)
{
  address a = { 2, (WORD)(port >> 8 | (port & 255) << 8), ip, { 0, 0 } };
  u32 on = 1;
  u32 s = n.socket(2, 1, 6);
  *why = 0;
  if (s == NONE) { *why = n.error(); return NONE; }
  n.ioctl(s, (long)FIONBIO, &on);
  if (n.connect(s, &a, 16)) {
    *why = n.error();
    if (*why == 10035) {                               /* under way */
      int r = ready_to(s, 1, CONNECT), e = 0, len = 4;
      *why = r > 0 ? 0 : 10060;
      if (r) { if (!n.get_option(s, 0xFFFF, 0x1007, &e, &len) && e) *why = e; else if (r < 0) *why = 10060; }
    }
  }
  if (*why) { n.close(s); return NONE; }
  return s;                                            /* it stays non-blocking */
}

/* The unit's firewall stops an app's connections with 10013. If the rule of firewall.c does not do, the address is registered with
 * the unit's framework as well: first in the form that is known to work, then with our own port. */
static u32 open_to(u32 ip, int port, int *why)
{
  static int way;                                      /* what has worked: 0 the rule alone, 1 and 2 registered */
  static u32 way_ip;
  static int told;                                     /* the log is not filled with the same line */
  const u8 *p = (const u8 *)&ip;
  char host[40];
  firewall_permit(port);
  if (way_ip != ip) way = 0;
  u32 s = try_to(ip, port, why);
  for (int i = 1; s == NONE && *why == 10013 && i <= 2; i++) {
    if (way) i = way;                                  /* it was given back meanwhile: the same once more */
    fmt(host, sizeof host, i == 1 ? "%d.%d.%d.%d" : "%d.%d.%d.%d:%d", p[0], p[1], p[2], p[3], port);
    if (told < 20) { told++; LOG("[net] the unit's firewall refuses: registering the address, way %d", i); }
    if (permit_ask(host)) s = try_to(ip, port, why);
    if (s != NONE || *why != 10013) { way = i; way_ip = ip; LOG("[net] way %d has opened it", i); }
    else if (way) { way = 0; break; }
  }
  return s;
}

/* ---- HTTP ---- */

static int send_all(u32 s, const char *p, int len)
{
  u32 t = GetTickCount();
  while (len > 0) {
    if (GetTickCount() - t > ANSWER || ready_to(s, 1, 1000) < 0) return 0;
    int k = n.send(s, p, len, 0);
    if (k > 0) { p += k; len -= k; }
    else if (n.error() != 10035) return 0;
  }
  return 1;
}

static int same_word(const char *a, const char *b)     /* a begins with b, whatever the case; b is in small letters */
{
  for (; *b; a++, b++) if ((*a >= 'A' && *a <= 'Z' ? *a + 32 : *a) != *b) return 0;
  return 1;
}

/* reads an answer into `answer`; *body and *len: its body, which ends with 0. The status, or 0 if it is not whole. */
static int read_answer(u32 s, char **body, u32 *len)
{
  u32 got = 0, t = GetTickCount(), head = 0, want = 0;
  int status = 0;
  for (;;) {
    if (GetTickCount() - t > ANSWER) return 0;
    int r = ready_to(s, 0, 500);
    if (!r) continue;
    int k = r < 0 ? -1 : n.recv(s, answer + got, (int)(sizeof answer - 1 - got), 0);
    if (k < 0 && r > 0 && n.error() == 10035) continue;
    if (k <= 0) return 0;                              /* over before all of it was there */
    u32 from = got > 3 ? got - 3 : 0;
    got += (u32)k;
    answer[got] = 0;
    if (!head) {
      for (u32 i = from; i + 4 <= got; i++) if (!memcmp(answer + i, "\r\n\r\n", 4)) { head = i + 4; break; }
      if (!head) { if (got > 4000) return 0; continue; }
      if (memcmp(answer, "HTTP/1.", 7) || head < 14) return 0;
      status = str_int(answer + 9, 0);
      int known = 0;
      for (u32 i = 0; i + 4 < head; i++) if (answer[i] == '\n' && same_word(answer + i + 1, "content-length:")) { known = 1; want = (u32)str_int(answer + i + 16, -1); }
      if (!known || want > BODY_MOST) { LOGE("[net] an answer of status %d cannot be used, length %d", status, known ? (int)want : -1); return 0; }
    }
    if (got - head >= want) { answer[head + want] = 0; *body = answer + head; *len = want; return status; }
    if (got >= sizeof answer - 1) return 0;
  }
}

/* one request; 0: no answer, and *why says so. *sent: it may have arrived */
static int request(const settings *g, const job *j, char **body, u32 *len, int *why, int *sent)
{
  static char q[PATH_MOST + PATCH_MOST + 400];
  static u32 good;                                     /* the address that has answered last */
  *why = 0; *sent = 0;
  for (int turn = 0; turn <= g->count; turn++) {       /* the good one first, then all others */
    u32 ip = 0;
    if (!turn) { for (int i = 0; i < g->count; i++) if (g->ip[i] == good) ip = good; } else if (g->ip[turn - 1] != good) ip = g->ip[turn - 1];
    if (!ip) continue;
    int e;
    u32 s = open_to(ip, g->port, &e);
    if (s == NONE) { if (!*why || e == 10061) *why = e; continue; }
    const u8 *p = (const u8 *)&ip;
    int k = fmt(q, sizeof q, "%s /api/car%s HTTP/1.1\r\nHost: %d.%d.%d.%d:%d\r\nAuthorization: Bearer %s\r\nConnection: close\r\n", j ? "POST" : "GET", j ? j->path : "", p[0], p[1], p[2], p[3], g->port, g->key);
    k += j ? fmt(q + k, (int)sizeof q - k, "Content-Type: application/json\r\nContent-Length: %u\r\n\r\n%s", (u32)strlen(j->body), j->body) : fmt(q + k, (int)sizeof q - k, "\r\n");
    *sent = 1;
    int status = send_all(s, q, k) ? read_answer(s, body, len) : 0;
    n.close(s);
    if (status) { good = ip; return status; }
    *why = -1;
    if (j) return 0;                                   /* it may have been done: not a second time */
  }
  if (!*sent) good = 0;
  return 0;
}

/* ---- what the page is told ---- */

static void tell(int link, const char *problem)
{
  lock_in(&lk);
  if (said.link != link || !str_eq(said.problem, problem)) { said.link = link; fmt(said.problem, sizeof said.problem, "%s", problem); said.link_seq++; }
  lock_out(&lk);
}

static void reply(const char *json)
{
  int error = json[1] != '}';
  lock_in(&lk);
  if (error || !unread) { fmt(said.reply, sizeof said.reply, "%s", json); said.reply_seq++; unread = error; }     /* a good answer does not hide it */
  lock_out(&lk);
}
#define REPLY(text) reply("{\"error\":{\"message\":\"" text "\"}}")

static const char *meaning(int e)
{
  switch (e) {
  case 10061: return "Der Rechner zu Hause antwortet, aber Rulla l\xc3\xa4uft dort nicht.";
  case 10013: return "Die Firewall des Autos l\xc3\xa4sst die Verbindung nicht zu.";
  case 10050: case 10051: case 10065: return "Das Auto ist mit keinem WLAN verbunden.";
  case -1: return "Die Antwort von zu Hause ist nicht vollst\xc3\xa4ndig angekommen.";
  }
  return "Rulla ist nicht erreichbar. Ist das Auto im WLAN zu Hause?";
}

int net_take(net_news *to, char *text)
{
  int r = 0;
  lock_in(&lk);
  if (to->link_seq != said.link_seq) r |= 1;
  if (to->state_seq != said.state_seq) { r |= 2; memcpy(text, state, state_len + 1); }
  if (to->reply_seq != said.reply_seq) { r |= 4; unread = 0; }
  if (r) *to = said;
  lock_out(&lk);
  return r;
}

/* ---- the thread ---- */

int net_ask(const char *path, const char *body)
{
  int ok = 0;
  for (const char *c = path; *c; c++) if (*c < 33 || *c > 126) return 0;        /* it goes into the first line of the request */
  if (path[0] != '/' || strlen(path) >= PATH_MOST || strlen(body) >= PATCH_MOST) return 0;
  lock_in(&lk);
  if (job_in - job_out < JOBS) {
    job *j = &jobs[job_in % JOBS];
    j->at = GetTickCount();
    memcpy(j->path, path, strlen(path) + 1);
    memcpy(j->body, body, strlen(body) + 1);
    job_in++; ok = 1;
  }
  lock_out(&lk);
  net_wake();
  return ok;
}

static void ask(const settings *g, const job *j)
{
  static int told;
  char *body = 0;
  u32 len = 0;
  int why, sent, status = request(g, j, &body, &len, &why, &sent);
  if (told != (status ? status : why)) { told = status ? status : why; LOG("[net] %s: %d", status ? "answer" : "no answer, error", told); }
  if (status == 200) {
    lock_in(&lk);
    if (len != state_len || memcmp(state, body, len)) { memcpy(state, body, len + 1); state_len = len; said.state_seq++; }
    lock_out(&lk);
    tell(LINK_UP, "");
    if (j) reply("{}");
  } else if (status == 401) {
    tell(LINK_DOWN, "Der Schl\xc3\xbcssel passt nicht mehr. Richte das Auto mit einem USB-Stick neu ein.");
    if (j) REPLY("Nicht geschaltet.");
  } else if (status) {
    if (j) { if (len < sizeof said.reply && body[0] == '{') reply(body); else REPLY("Das hat nicht geklappt."); }
    else tell(LINK_DOWN, "Rulla zu Hause meldet einen Fehler.");
  } else {
    tell(LINK_DOWN, meaning(why));
    if (j) { if (sent) REPLY("Keine Antwort. Ob geschaltet wurde, ist nicht sicher."); else REPLY("Nicht geschaltet: keine Verbindung."); }
  }
}

static DWORD net_thread(void *unused)
{
  static settings g;
  static job j;
  unsigned seq = 0;
  u32 last = GetTickCount() - EVERY;
  (void)unused;
  for (;;) {
    int have = 0;
    lock_in(&lk);
    if (job_in != job_out) { j = jobs[job_out++ % JOBS]; have = 1; }
    lock_out(&lk);
    unsigned q = settings_get(&g);
    if (q != seq) { seq = q; last = GetTickCount() - EVERY; tell(g.count ? LINK_SEARCHING : LINK_NONE, ""); }
    if (have && !g.count) { REPLY("Nicht geschaltet: keine Verbindung."); continue; }
    if (have && GetTickCount() - j.at > STALE) { REPLY("Nicht geschaltet: Es hat zu lange gedauert."); continue; }
    if (g.count && (have || again || (visible && GetTickCount() - last >= EVERY))) {
      if (again || (!have && GetTickCount() - last > STALE)) tell(LINK_SEARCHING, "");      /* what is known is old: opened again */
      again = 0;
      load();
      if (!n.ok) { tell(LINK_DOWN, "Das Netzwerk des Autos ist nicht verf\xc3\xbcgbar."); if (have) REPLY("Nicht geschaltet: keine Verbindung."); }
      else ask(&g, have ? &j : 0);
      last = GetTickCount();
      continue;
    }
    WaitForSingleObject(wake, 250);
  }
  return 0;
}

void net_wake(void) { if (wake) SetEvent(wake); }
void net_retry(void) { again = 1; net_wake(); }
void net_visible(int on) { visible = on; if (on) net_wake(); }
void net_start(void)
{
  lock_init(&lk);
  wake = CreateEventW(0, 0, 0, 0);
  thread_start("net", net_thread, 0, 0, 252);
}
