/* shell.cpp - the app's dealings with the unit's HMI: where on the screen it may draw, and when. Also what goes between the QML
 * and net.c.
 *
 * From SensusAndroidAutoPlus and Homebrew (SPAppstore), where it runs on a car; shortened. The sequence follows sls13n's sensus-sdk.
 * Built with ihu/toolchain.py and no Qt headers, so the object that receives Qt signals has its meta-object written out by hand
 * below (what moc would generate for a class with six slots). */
#include "view.h"

/* ---- meta-object of RullaShell ------------------------------------------------ */

static const struct {
  QByteArrayData data[8];
  char chars[55];
} shell_strings = {
  { /* offset = where the text starts, counted from its own entry */
    { -1, 10, 0, 8 * 16 - 0 * 16 + 0 },      /* 0 "RullaShell" */
    { -1, 6, 0, 8 * 16 - 1 * 16 + 11 },      /* 1 "onWill" */
    { -1, 0, 0, 8 * 16 - 2 * 16 + 18 },      /* 2 "" */
    { -1, 5, 0, 8 * 16 - 3 * 16 + 19 },      /* 3 "onDid" */
    { -1, 7, 0, 8 * 16 - 4 * 16 + 25 },      /* 4 "onFrame" */
    { -1, 6, 0, 8 * 16 - 5 * 16 + 33 },      /* 5 "onFull" */
    { -1, 5, 0, 8 * 16 - 6 * 16 + 40 },      /* 6 "onAsk" */
    { -1, 7, 0, 8 * 16 - 7 * 16 + 46 },      /* 7 "onRetry" */
  },
  "RullaShell\0onWill\0\0onDid\0onFrame\0onFull\0onAsk\0onRetry\0"
};

static const unsigned shell_data[] = {
  7,        /* revision */
  0,        /* class name */
  0, 0,     /* class info */
  6, 14,    /* methods: count, offset */
  0, 0,     /* properties */
  0, 0,     /* enums */
  0, 0,     /* constructors */
  0,        /* flags */
  0,        /* signal count */
  /* slots: name, argc, parameters, tag, flags (public slot) */
  1, 0, 44, 2, 0x0a,
  3, 0, 45, 2, 0x0a,
  4, 0, 46, 2, 0x0a,
  5, 0, 47, 2, 0x0a,
  6, 0, 48, 2, 0x0a,
  7, 0, 49, 2, 0x0a,
  /* parameters: return type only (QMetaType::Void) */
  43, 43, 43, 43, 43, 43,
  0
};

class RullaShell;
static void shell_static_metacall(QObject *o, QMetaObject::Call c, int id, void **a);
static QMetaObject shell_meta = { { 0 /* QObject's, set at start */, &shell_strings, shell_data, shell_static_metacall, 0, 0 } };

/* ---- the collapsed tile ----------------------------------------------------------- */

/* What the home screen shows while the app's tile is collapsed, or another app is in it, is what the app itself
 * registers: a name and a picture (QIVIBuiltInSystemUI::registerAppDescriptions). The manifest's icons are for the
 * menu. The unit draws the last description over the open app too, so there it has to be empty. (As in sls13n's
 * sensus-capture, MIT licence, whose tile shows both on a car.)
 * The three strings are passed as addresses, and the function called destroys them. Each text has room for 63 bytes. */
typedef void (*register_fn)(void *ui, void *name, void *spoken, void *picture, int slider, unsigned, unsigned, unsigned, int);
static register_fn register_app;
static wchar_t tile_picture[320];

static void put_text(void *at, const wchar_t *s) { new (at) QString(QString::fromWCharArray((const ushort_t *)s, (int)ihu_wcslen(s))); }

static void describe(QIVIBuiltInSystemUI *ui, bool collapsed)
{
  void *text[3];
  if (!register_app) return;
  put_text(&text[0], collapsed ? L"Rulla" : L"");
  put_text(&text[1], L"");
  put_text(&text[2], collapsed ? tile_picture : L"");
  register_app(ui, &text[0], &text[1], &text[2], 0, 0, 0, 0, 0);
  LOG("[view] tile: %s", collapsed ? "name and picture given" : "cleared, the app is open");
}

static bool same(const char *a, const char *b) { while (*a && *a == *b) a++, b++; return *a == *b; }

/* ---- the handshake --------------------------------------------------------------- */

class RullaShell : public QObject {
public:
  QQuickView *const view;

  RullaShell(QQuickView *v, QIVIBuiltInSystemUI *ui)
    : QObject(0), view(v), sysui(ui), timer(0), ticks(0), changing(false), allowed(false), loaded(false), frames(0), blank(0), beat(0), beats(0),
      described(0), driving(-2), last(), news() { }

  const QMetaObject *metaObject() const override { return &shell_meta; }
  void *qt_metacast(const char *name) override { return name && same(name, "RullaShell") ? this : QObject::qt_metacast(name); }
  int qt_metacall(QMetaObject::Call c, int id, void **a) override
  {
    id = QObject::qt_metacall(c, id, a);
    if (id < 0) return id;
    if (c == QMetaObject::InvokeMetaMethod) {
      if (id < 6) shell_static_metacall(this, c, id, a);
      id -= 6;
    }
    return id;
  }

  QObject *root() { return reinterpret_cast<QObject *>(view->rootObject()); }
  void set(const char *name, int v) { if (root()) root()->setProperty(name, QVariant(v)); }
  void set(const char *name, const char *utf8)
  {
    static wchar_t w[BODY_MOST + 1];
    if (!root()) return;
    int n = MultiByteToWideChar(65001, 0, utf8, -1, w, BODY_MOST + 1);
    if (n <= 0) for (n = 0; n < BODY_MOST && (w[n] = (wchar_t)(unsigned char)utf8[n]); n++) ;
    else n--;
    root()->setProperty(name, QVariant(QString::fromWCharArray((const ushort_t *)w, n)));
  }

  /* The HMI is about to change this app's place, or the user has begun to swipe to another pane: say "go
   * ahead" and stay on the screen, as Volvo's own apps do. onDid says how it ended. */
  void onWill()
  {
    changing = true;
    described = 0;                                     /* given anew after every change, as the unit may have shown another app */
    watch();
    sysui->reportWillSetWidgetStateCompleted(QIVIBuiltInSystemUI::PausingResultNoCapture);
  }

  /* the change is done: take the new place and report at once */
  void onDid()
  {
    changing = false;
    applyLayout();
    sysui->reportDidSetWidgetStateCompleted(QIVIBuiltInSystemUI::DrawingResultFirstDrawCompleted);
    watch();
  }

  void onFrame() { if (!frames++) LOG("[view] first frame drawn"); }

  void onFull()
  {
    LOG("[view] full screen asked for");
    if (sysui) sysui->requestFullScreenView();
  }

  /* ask(string path, string body) of main.qml. The page does not offer it while the car drives; this is the second lock on that door. */
  void onAsk(void **a)
  {
    static char path[PATH_MOST], body[PATCH_MOST];
    if (!a || !a[1] || !a[2]) return;
    bool ok = car_driving != 1 && ascii(path, PATH_MOST, *(const QString *)a[1]) && ascii(body, PATCH_MOST, *(const QString *)a[2]) && net_ask(path, body);
    if (!ok) { LOGE("[view] a wish was not taken"); set("reply", "{\"error\":{\"message\":\"Nicht geschaltet.\"}}"); set("replies", (int)++refused + 1000000); }
  }

  void onRetry() { net_retry(); }

  /* the QML is there: show the window if the unit already gave the app its place */
  void start()
  {
    loaded = true;
    set("version", APP_VERSION);
    beat = startTimer(100, Qt::CoarseTimer);
    if (!sysui) {                                      /* no way to ask the unit: just show it */
      last.x = 10; last.y = 56; last.width = 748; last.height = 856; last.layoutState = 4;
      place(last);
      render(true);
      return;
    }
    applyLayout();
    watch();
  }

  /* The window covers the whole screen and stays there; the app moves inside it (qml/main.qml). */
  void applyLayout()
  {
    if (!sysui) return;
    SystemUI_LayoutInfo l = sysui->getWidgetAttribute();
    int now = l.layoutState == 2 ? 1 : 2;
    if (described != now) { described = now; describe(sysui, now == 1); }
    if (changing && l.layoutState != 3 && l.layoutState != 4) return;      /* on its way out: as it is until onDid */
    if (l.x != last.x || l.y != last.y || l.width != last.width || l.height != last.height || l.secondaryY != last.secondaryY || l.layoutState != last.layoutState) {
      last = l;
      LOG("[view] layout x=%d y=%d w=%d h=%d free from %d,%d state=%u", l.x, l.y, l.width, l.height, l.secondaryX, l.secondaryY, l.layoutState);
      place(l);
    }
    render(l.layoutState == 3 || l.layoutState == 4);    /* on the home screen, full screen */
  }

  void place(const SystemUI_LayoutInfo &l)
  {
    int top = l.layoutState == 3 && l.secondaryY > l.y && l.secondaryY < l.y + l.height - 100 ? l.secondaryY : l.y;     /* a banner of the unit covers what is above */
    set("safeX", l.x); set("safeY", l.y); set("safeWidth", l.width); set("safeHeight", l.height); set("freeY", top); set("layoutState", (int)l.layoutState);
  }

protected:
  void timerEvent(QTimerEvent *e) override
  {
    if (e->timerId() == beat) { onBeat(); return; }
    /* right after a change the unit may not have settled the place yet: ask again for six seconds */
    applyLayout();
    /* shown for two seconds and nothing drawn: the window is hidden and shown again, which brought the first frame of Homebrew's early versions */
    if (allowed && !frames && ++blank % 8 == 0) {
      LOG("[view] no frame drawn yet: the window is shown again");
      view->window()->hide();
      view->window()->show();
      view->window()->requestActivate();
      if (blank < 40) ticks = 24;
    }
    if (--ticks <= 0 && timer) { killTimer(timer); timer = 0; LOG("[view] settled: state %u, %u frames drawn", last.layoutState, frames); }
  }

private:
  static bool ascii(char *to, int cap, const QString &s)
  {
    const ushort_t *w = s.utf16();
    int i = 0;
    for (; w[i]; i++) { if (i >= cap - 1 || w[i] < 32 || w[i] > 126) return false; to[i] = (char)w[i]; }
    to[i] = 0;
    return true;
  }

  void onBeat()                                        /* ten times a second */
  {
    static char state[BODY_MOST + 1];
    permit_beat();
    beats++;
    if (driving != car_driving) set("driving", driving = car_driving);
    if (!allowed && beats % 10) return;
    int what = net_take(&news, state);
    if (what & 1) { set("problem", news.problem); set("link", news.link); }
    if (what & 2) set("home", state);
    if (what & 4) { set("reply", news.reply); set("replies", (int)news.reply_seq); }
  }

  void watch()
  {
    ticks = 24;
    if (!timer) timer = startTimer(250, Qt::CoarseTimer);
  }

  void render(bool on)
  {
    if (on == allowed || (on && !loaded)) return;
    allowed = on;
    net_visible(on);
    LOG("[view] window %s", on ? "shown" : "hidden");
    if (!on) { view->window()->hide(); return; }
    view->window()->show();
    view->window()->requestActivate();
  }

  QIVIBuiltInSystemUI *sysui;
  int timer, ticks;
  bool changing, allowed, loaded;
  unsigned frames, blank;
  int beat;                                            /* the timer of onBeat */
  unsigned beats, refused = 0;
  int described;                                       /* the tile: 0 to be given, 1 name and picture, 2 empty */
  int driving;
  SystemUI_LayoutInfo last;
  net_news news;
};

static void shell_static_metacall(QObject *o, QMetaObject::Call c, int id, void **a)
{
  RullaShell *s = static_cast<RullaShell *>(o);
  if (c != QMetaObject::InvokeMetaMethod) return;
  if (id == 0) s->onWill();
  else if (id == 1) s->onDid();
  else if (id == 2) s->onFrame();
  else if (id == 3) s->onFull();
  else if (id == 4) s->onAsk(a);
  else if (id == 5) s->onRetry();
}

static bool link_signal(QObject *sender, const char *signal, QObject *receiver, const char *slot, const char *what, Qt::ConnectionType how = Qt::AutoConnection)
{
  /* "2" and "1" are what Qt's SIGNAL() and SLOT() macros put in front */
  QMetaObject::Connection c = QObject::connect(sender, signal, receiver, slot, how);
  LOG("[view] connect %s: %s", what, c.d_ptr ? "ok" : "FAILED");
  return c.d_ptr != 0;
}

/* ---- IVIExtension.dll, loaded while running ------------------------------------------ */

struct LateImport { void **slot; const char *name; };
extern "C" LateImport late_IVIExtension[];                /* made by ihu/toolchain.py from qt.imports */

static bool load_ivi()
{
  HANDLE m = LoadLibraryW(L"IVIExtension.dll");
  if (!m) { LOG("[view] IVIExtension.dll cannot be loaded, error %u", GetLastError()); return false; }
  for (LateImport *f = late_IVIExtension; f->slot; f++) {
    wchar_t w[200];
    int i = 0;
    for (; f->name[i] && i < 199; i++) w[i] = (wchar_t)f->name[i];
    w[i] = 0;
    *f->slot = GetProcAddressW(m, w);
    if (!*f->slot) { LOG("[view] IVIExtension.dll has no %s", f->name); return false; }
  }
  register_app = (register_fn)GetProcAddressW(m, L"?registerAppDescriptions@QIVIBuiltInSystemUI@@QAAXVQString@@00W4SliderType@1@III_N@Z");
  if (!register_app) LOG("[view] IVIExtension.dll cannot register a name for the tile");
  wsprintfW(tile_picture, L"%sapp\\tile_icon.png", g_base);
  LOG("[view] IVIExtension.dll loaded");
  return true;
}

/* ---- setting it up ------------------------------------------------------------------- */

RullaShell *shell_start(QQuickView *view)
{
  QIVIBuiltInSystemUI *sysui = load_ivi() ? new (ihu_alloc(1024)) QIVIBuiltInSystemUI() : 0;
  shell_meta.d.superdata = qobject_meta_import;
  RullaShell *shell = new (ihu_alloc(sizeof(RullaShell) + 64)) RullaShell(view, sysui);
  link_signal(view->object(), "2frameSwapped()", shell, "1onFrame()", "frameSwapped");
  if (sysui) {
    link_signal(sysui->object(), "2notifyWillSetWidgetState()", shell, "1onWill()", "notifyWillSetWidgetState");
    link_signal(sysui->object(), "2notifyDidSetWidgetState()", shell, "1onDid()", "notifyDidSetWidgetState");
    sysui->requestSwitchImageOperationOnTile(true);
  }
  return shell;
}

void shell_qml_loaded(RullaShell *shell)
{
  QObject *root = reinterpret_cast<QObject *>(shell->view->rootObject());
  if (root) {
    link_signal(root, "2fullScreenAsked()", shell, "1onFull()", "fullScreenAsked");
    link_signal(root, "2ask(QString,QString)", shell, "1onAsk()", "ask");
    link_signal(root, "2retry()", shell, "1onRetry()", "retry");
  }
  else LOG("[view] the QML did not load");
  shell->start();
}
