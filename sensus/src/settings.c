/* settings.c - data\settings.txt: lines "name = value", as "rulla auto" writes them on a USB stick:
 *   address = 192.168.178.20     up to four, tried in this order
 *   port = 4663
 *   key = ...                    letters, digits, - and _ : it goes into a line of HTTP */
#include "unit.h"

static settings now_set;
static unsigned seq = 1;
static lock lk;

static int parse_ip(const char *t, u32 *ip)            /* "1.2.3.4", in the order of the network */
{
  u32 out = 0;
  for (int i = 0; i < 4; i++) {
    u32 v = 0; int d = 0;
    for (; *t >= '0' && *t <= '9' && d < 4; t++, d++) v = v * 10 + (u32)(*t - '0');
    if (!d || d > 3 || v > 255 || *t != (i < 3 ? '.' : 0)) return 0;
    if (i < 3) t++;
    out |= v << 8 * i;
  }
  *ip = out;
  return out != 0;
}

static int good_key(const char *k)
{
  int n = 0;
  for (; *k; k++, n++) if (!((*k >= 'a' && *k <= 'z') || (*k >= 'A' && *k <= 'Z') || (*k >= '0' && *k <= '9') || *k == '-' || *k == '_')) return 0;
  return n >= 16;
}

int settings_text(const char *t, u32 n)
{
  static settings s;                                   /* only one thread at a time reads a file: the start, then the log's */
  u32 i = 0;
  memset(&s, 0, sizeof s);
  s.port = 4663;
  while (i < n) {
    char name[16], value[80];
    int a = 0, b = 0;
    while (i < n && t[i] != '=' && t[i] != '\n') { char c = t[i++]; if (c > ' ' && c < 127 && a < 15) name[a++] = c; }
    if (i < n && t[i] == '=') { i++; while (i < n && t[i] != '\n') { char c = t[i++]; if (c > ' ' && b < 79) value[b++] = c; } }
    if (i < n) i++;
    name[a] = value[b] = 0;
    if (str_eq(name, "address")) { if (s.count < ADDRESSES && parse_ip(value, &s.ip[s.count])) s.count++; }
    else if (str_eq(name, "port")) s.port = str_int(value, 0);
    else if (str_eq(name, "key") && good_key(value)) memcpy(s.key, value, sizeof value);
  }
  if (!s.count || !s.key[0] || s.port < 1 || s.port > 65535) {
    LOGE("[settings] not complete: %d addresses, port %d, key %s", s.count, s.port, s.key[0] ? "there" : "missing");
    return 0;
  }
  lock_in(&lk); now_set = s; seq++; lock_out(&lk);
  LOG("[settings] %d addresses, port %d", s.count, s.port);
  return 1;
}

unsigned settings_get(settings *to)
{
  lock_in(&lk);
  *to = now_set;
  unsigned r = seq;
  lock_out(&lk);
  return r;
}

void settings_load(void)
{
  static wchar_t path[320];
  DWORD n = 0;
  lock_init(&lk);
  wsprintfW(path, L"%ssettings.txt", g_data);
  char *b = ihu_file_exists(path) ? ihu_read_file(path, &n) : 0;
  if (!b) { LOG("[settings] none yet"); return; }
  settings_text(b, n);
  ihu_free(b);
}
