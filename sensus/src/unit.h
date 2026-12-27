/* unit.h - what the files of the app share. Everything here is C; the window is C++ (shell.cpp). */
#pragma once
#include <ihu/ihu.h>
#include "util.h"
#ifdef __cplusplus
extern "C" {
#endif

#define APP_FOLDER L"Rulla"                            /* in the log folder all apps share, and on the USB stick with the settings */

/* ---- log.c: nothing private belongs into a line, any app can read it ---- */
enum { LOG_ERROR, LOG_INFO, LOG_DETAIL };
void log_start(const wchar_t *program);
void log_flush(void);
void log_run(void);                                    /* the thread that writes it, and looks for settings on a USB stick */
void log_line(int level, const char *f, ...);          /* from any thread, never waits for the disk */
#define LOGE(...) log_line(LOG_ERROR, __VA_ARGS__)
#define LOG(...) log_line(LOG_INFO, __VA_ARGS__)
#define LOGD(...) log_line(LOG_DETAIL, __VA_ARGS__)
extern const wchar_t *g_data;                          /* "...\0x000000E6\data\" */

typedef struct { int cs[8]; } lock;                    /* CRITICAL_SECTION */
#define lock_init(l) InitializeCriticalSection(l)
#define lock_in(l) EnterCriticalSection(l)
#define lock_out(l) LeaveCriticalSection(l)
HANDLE thread_start(const char *name, DWORD (*fn)(void *), void *arg, DWORD stack, int priority);     /* 251: normal */
void *dll_function(HANDLE dll, const char *name);      /* with a line in the log if it is not there */
HANDLE dll_load(const char *name);

/* ---- settings.c ---- */
#define ADDRESSES 4
typedef struct {
  int count;                                           /* of addresses; 0: nothing is set up */
  u32 ip[ADDRESSES];                                   /* in the order of the network */
  int port;
  char key[80];
} settings;
void settings_load(void);                              /* once, at the start */
int settings_text(const char *text, u32 n);            /* 1: complete, and taken over */
unsigned settings_get(settings *to);                   /* a number that changes with them */

/* ---- net.c: Rulla at home, over HTTP; firewall.c, permit.cpp: the leave for it ---- */
int firewall_permit(int port);
int permit_ask(const char *host);
enum { LINK_NONE, LINK_SEARCHING, LINK_UP, LINK_DOWN };
#define BODY_MOST (128 * 1024)
#define PATH_MOST 1000
#define PATCH_MOST 200
void net_start(void);
void net_wake(void);
void net_retry(void);                                  /* look for the server now, not at the next turn */
void net_visible(int on);                              /* it only asks while the app can be seen */
int net_ask(const char *path, const char *body);       /* 1: it will be sent, once and never again */
/* What is new since the numbers the caller has; the texts are UTF-8 and end with 0. Bits: 1 link and problem, 2 state, 4 reply. */
typedef struct { unsigned link_seq, state_seq, reply_seq; int link; char problem[240]; char reply[600]; } net_news;
int net_take(net_news *n, char *state);                /* state: BODY_MOST + 1 bytes */

/* ---- car.c ---- */
void car_start(void);
extern volatile int car_driving;                       /* -1: not told yet, 0: everything may be used, 1: the driver is restricted */
void *qvi(const char *name);                           /* a function of QtVictoriaIF.dll */
#ifdef __cplusplus
}
#endif
