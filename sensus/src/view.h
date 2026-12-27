/* view.h - what the C++ files of the app share. From SensusAndroidAutoPlus, shortened. */
#pragma once
#include "qt_min.h"
#include "unit.h"

inline void *operator new(unsigned int, void *p) { return p; }

extern const QMetaObject *const qobject_meta_import __asm__("__imp_?staticMetaObject@QObject@@2UQMetaObject@@B");
extern "C" wchar_t g_base[260];                      /* the package folder, "\\HDD3\\Qt\\0x000000E6\\" */

/* shell.cpp */
class RullaShell;
RullaShell *shell_start(QQuickView *view);           /* before the QML is loaded */
void shell_qml_loaded(RullaShell *shell);            /* after it */

/* permit.cpp, all on the window's thread */
void permit_start();
void permit_beat();                                  /* ten times a second */
void permit_stop();
