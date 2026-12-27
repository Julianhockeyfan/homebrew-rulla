#!/usr/bin/env python3
"""Runs build/pkg/Rulla.exe, the very file for the unit, in an ARM emulator, against a real Rulla server on this PC.

  python tests/emulate.py [A9|A15]     the processor of an IHU 3.0 or of a 3.2 (default)      needs: pip install unicorn, and Node

Windows CE, Qt, the car and its firewall are stand-ins, taken over from SensusAndroidAutoPlus's tests/emulate.py, whose author wrote
them from what was read out of the unit's files. So this shows that the program does what it should with them, not that the unit
behaves like them. Time is made up; the connections are real."""
import json
import os
import re
import select
import shutil
import socket
import struct
import subprocess
import sys

from unicorn import Uc, UcError, UC_ARCH_ARM, UC_HOOK_CODE, UC_MODE_THUMB
from unicorn.arm_const import *

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CPU = sys.argv[1] if len(sys.argv) > 1 else "A15"
PKG, OUT = os.path.join(HERE, "build", "pkg"), os.path.join(HERE, "build", "emulate", CPU)
UNIT = os.path.join(OUT, "unit")
APP = "\\HDD3\\Qt\\0x000000e6\\app\\"
DATA = os.path.join(UNIT, "HDD3", "Qt", "0x000000e6", "data")
STUBS, HEAP, HEAP_SIZE, STACKS, STACK, BACK = 0x70000000, 0x20000000, 0x04000000, 0x60000000, 0x100000, 0x700FFF00
R = [UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2, UC_ARM_REG_R3]
NEVER = float("inf")
shutil.rmtree(OUT, ignore_errors=True)
os.makedirs(os.path.dirname(DATA))
os.makedirs(os.path.join(UNIT, "Temp"))
shutil.copytree(PKG, os.path.join(UNIT, "HDD3", "Qt", "0x000000e6", "app"))

uc = Uc(UC_ARCH_ARM, UC_MODE_THUMB)
uc.ctl_set_cpu_model({"A9": UC_CPU_ARM_CORTEX_A9, "A15": UC_CPU_ARM_CORTEX_A15}[CPU])
uc.reg_write(UC_ARM_REG_C1_C0_2, uc.reg_read(UC_ARM_REG_C1_C0_2) | (0xF << 20))
uc.reg_write(UC_ARM_REG_FPEXC, 0x40000000)
u32 = lambda a: struct.unpack("<I", uc.mem_read(a, 4))[0]
i32 = lambda a: struct.unpack("<i", uc.mem_read(a, 4))[0]
s32 = lambda v: v - (1 << 32) if v >> 31 else v
w32 = lambda a, *v: uc.mem_write(a, struct.pack("<%dI" % len(v), *[x & 0xFFFFFFFF for x in v]))


def raw(a):
    b = b""
    while b"\0" not in b: b += bytes(uc.mem_read(a + len(b), 64))
    return b[:b.index(b"\0")]


def cstr(a): return raw(a).decode("latin-1")


def wstr(a, n=None):
    if n is not None: return bytes(uc.mem_read(a, 2 * n)).decode("utf-16le")
    b = b""
    while True:
        b += bytes(uc.mem_read(a + len(b), 2))
        if b[-2:] == b"\0\0": return b[:-2].decode("utf-16le")


wput = lambda a, t: uc.mem_write(a, t.encode("utf-16le") + b"\0\0")

# ---- memory: a fence behind each block ----
uc.mem_map(HEAP, HEAP_SIZE); uc.mem_map(STUBS, 0x100000); uc.mem_map(STACKS, 16 * STACK)
heap_at, sizes, spare = HEAP, {}, {}


def alloc(n):
    global heap_at
    n = max(8, (n + 7) & ~7)
    if spare.get(n): a = spare[n].pop(); uc.mem_write(a, b"\0" * n)
    else:
        a, heap_at = heap_at, heap_at + n + 16
        assert heap_at < HEAP + HEAP_SIZE, "out of memory"
        uc.mem_write(a + n, b"\xA5" * 16)
    sizes[a] = n
    return a


def fences(): return [hex(a) for a, n in sizes.items() if bytes(uc.mem_read(a + n, 16)) != b"\xA5" * 16]


# ---- the program ----
exe = open(os.path.join(PKG, "Rulla.exe"), "rb").read()
pe = struct.unpack_from("<I", exe, 0x3C)[0]
opt = pe + 24
entry, base = struct.unpack_from("<I", exe, opt + 16)[0], struct.unpack_from("<I", exe, opt + 28)[0]
uc.mem_map(base, (struct.unpack_from("<I", exe, opt + 56)[0] + 0xFFF) & ~0xFFF)
for i in range(struct.unpack_from("<H", exe, pe + 6)[0]):
    vs, va, rs, ro = struct.unpack_from("<4I", exe, opt + struct.unpack_from("<H", exe, pe + 20)[0] + 40 * i + 8)
    uc.mem_write(base + va, exe[ro:ro + min(rs, vs)])
names, by_name = [], {}


def stub(name):
    if name not in by_name:
        by_name[name] = STUBS + 4 * len(names)
        uc.mem_write(by_name[name], b"\x70\x47\x00\xbf")      # bx lr
        names.append(name)
    return by_name[name] | 1


o = base + struct.unpack_from("<I", exe, opt + 104)[0]
while u32(o + 12):
    ilt, iat, k = base + (u32(o) or u32(o + 16)), base + u32(o + 16), 0
    while u32(ilt + 4 * k):
        n = cstr(base + u32(ilt + 4 * k) + 2)
        w32(iat + 4 * k, alloc(32) if n.startswith("?staticMetaObject") else stub(n))
        k += 1
    o += 20

# ---- threads: one runs until it waits ----
now, stop, threads, current, stacks, in_call, gui = 1000.0, None, [], None, list(range(16)), 0, None


class Thread:
    def __init__(self, fn, args, name):
        self.name, self.wake, self.on, self.then = name, now, None, None
        self.low = STACKS + STACK * stacks.pop(0)
        uc.mem_write(self.low, b"\xCD" * (STACK - 64))
        for r in R: uc.reg_write(r, 0)
        for r, a in zip(R, args): uc.reg_write(r, a & 0xFFFFFFFF)
        uc.reg_write(UC_ARM_REG_SP, self.low + STACK - 64)
        uc.reg_write(UC_ARM_REG_LR, BACK | 1)
        uc.reg_write(UC_ARM_REG_PC, fn)
        self.ctx, self.pc = uc.context_save(), fn

    def used(self): b = bytes(uc.mem_read(self.low, STACK - 64)); return len(b.lstrip(b"\xCD"))


def run(t, result=None):
    global current, stop
    current, stop = t, None
    uc.context_restore(t.ctx)
    if result is not None: uc.reg_write(R[0], result & 0xFFFFFFFF)
    try: uc.emu_start(t.pc, BACK)
    except UcError as e:
        print("CRASH in", t.name, e, "pc %x lr %x sp %x" % tuple(uc.reg_read(r) for r in (UC_ARM_REG_PC, UC_ARM_REG_LR, UC_ARM_REG_SP)))
        raise
    if stop is None: t.wake = NEVER; threads.remove(t) if t in threads else None; return "ended"
    t.pc, t.ctx = uc.reg_read(UC_ARM_REG_LR), uc.context_save()
    return stop


def pause(why, until, on=None, then=None):
    global stop
    assert not in_call, "the window's thread waits in " + why
    stop = why
    current.wake, current.on, current.then = until, on, then
    uc.emu_stop()


def call(fn, *args):
    """calls a function of the program on the window's thread, which waits in exec()"""
    global in_call, current
    before, current = current, gui
    uc.context_restore(gui.ctx)
    for r, v in zip(R, args): uc.reg_write(r, v & 0xFFFFFFFF)
    uc.reg_write(UC_ARM_REG_LR, BACK | 1)
    in_call = 1
    uc.emu_start(fn, BACK)
    in_call, current = 0, before
    return uc.reg_read(R[0])


# ---- the unit ----
files, events, mutexes, locks, props, links, timers, born, tiles, full_asked, asked = {}, {}, {}, {}, {}, {}, {}, [], [], [], set()
next_handle, last_error, layout, shown = 0x1000, 0, (0,) * 7, False


class Net:
    """the car's way to the outside: real sockets, behind a stand-in of the firewall"""
    rule, wants, registered, url, cb, error, hosts, socks, tried, cut, silent = 0, None, "", "", 0, 0, {}, {}, [], False, False


class Car: hu = 0


def real(path): return os.path.join(UNIT, *[p for p in path.split("\\") if p])
def arg(i): return uc.reg_read(R[i]) if i < 4 else u32(uc.reg_read(UC_ARM_REG_SP) + 4 * (i - 4))


def handle(v):
    global next_handle
    next_handle += 4
    files[next_handle] = v
    return next_handle


def find_data(a, path, name):
    p = os.path.join(path, name)
    uc.mem_write(a, b"\0" * 560); w32(a, 0x10 if os.path.isdir(p) else 0x80); w32(a + 28, 0, os.stat(p).st_size); wput(a + 40, name)


def connect():
    fam, port, *ip = struct.unpack(">HH4B", uc.mem_read(arg(1), 8))
    ip = ".".join(map(str, ip)); Net.tried.append(ip)
    assert fam == 0x200
    if Net.rule != port or (Net.wants is not None and Net.registered != Net.wants): Net.error = 10013; return 0xFFFFFFFF
    s = Net.socks[arg(0)] = {"s": None, "e": 10060}
    if ip in Net.hosts and not Net.cut:
        try: s["s"], s["e"] = socket.create_connection(("127.0.0.1", Net.hosts[ip]), 5), 0
        except ConnectionRefusedError: s["e"] = 10061
    Net.error = 10035
    return 0xFFFFFFFF


def on_call(_uc, at, _size, _):
    global last_error, shown
    n = names[(at - STUBS) // 4]
    r = 0
    if n == "EnterCriticalSection":
        o = locks.get(arg(0))
        assert o is None or o[0] is current, "%s waits for a lock that %s holds while it sleeps" % (current.name, o[0].name)
        locks[arg(0)] = (current, (o[1] if o else 0) + 1)
        return
    if n == "LeaveCriticalSection":
        o = locks[arg(0)]; assert o[0] is current
        locks[arg(0)] = (current, o[1] - 1) if o[1] > 1 else None
        return
    if n == "GetTickCount": r = int(now)
    elif n == "LocalAlloc": r = alloc(arg(1))
    elif n == "LocalFree": spare.setdefault(sizes.pop(arg(0)), []).append(arg(0))
    elif n == "Sleep": return pause("Sleep", now + max(1, arg(0)))
    elif n == "CreateEventW": r = handle(None); events[r] = bool(arg(2))
    elif n == "EventModify": events[arg(0)] = arg(1) == 3; r = 1
    elif n == "WaitForSingleObject":
        e, ms = arg(0), arg(1)
        if e in mutexes: assert mutexes[e] is None; mutexes[e] = current; uc.reg_write(R[0], 0); return

        def end():
            if events[e]: events[e] = False; return 0
            return 258
        return pause("Wait", NEVER if ms == 0xFFFFFFFF else now + ms, lambda: events[e], end)
    elif n in ("InitializeCriticalSection", "OutputDebugStringW"): pass
    elif n in ("GetSystemTime", "GetLocalTime"): uc.mem_write(arg(0), struct.pack("<8H", 2026, 12, 0, 27, 9, 5, 7, 0))
    elif n == "CreateMutexW": r = handle("mutex"); mutexes[r] = None
    elif n == "ReleaseMutex": assert mutexes[arg(0)] is current; mutexes[arg(0)] = None; r = 1
    elif n == "MoveFileW":
        a, b = real(wstr(arg(0))), real(wstr(arg(1)))
        if os.path.exists(a) and not os.path.exists(b): os.rename(a, b); r = 1
    elif n == "GetLastError": r = last_error
    elif n == "GetModuleFileNameW": wput(arg(1), APP + "Rulla.exe"); r = len(APP) + 9
    elif n == "MultiByteToWideChar":
        assert arg(0) == 65001 and arg(3) == 0xFFFFFFFF
        t = raw(arg(2)).decode("utf-8").encode("utf-16le"); assert len(t) // 2 < arg(5); uc.mem_write(arg(4), t + b"\0\0"); r = len(t) // 2 + 1
    elif n == "CreateFileW":
        p, w, how = real(wstr(arg(0))), arg(1) & 0x40000000, arg(4)
        try: r = handle(open(p, "rb" if not w else "r+b" if how in (3, 4) and os.path.exists(p) else "w+b")) if how != 3 or os.path.exists(p) else 0xFFFFFFFF
        except OSError: r = 0xFFFFFFFF
        last_error = 2 if r == 0xFFFFFFFF else 0
    elif n == "ReadFile": d = files[arg(0)].read(arg(2)); uc.mem_write(arg(1), d); w32(arg(3), len(d)); r = 1
    elif n == "WriteFile": d = bytes(uc.mem_read(arg(1), arg(2))); files[arg(0)].write(d); w32(arg(3), len(d)); r = 1
    elif n == "SetFilePointer": files[arg(0)].seek(s32(arg(1)), arg(3)); r = files[arg(0)].tell()
    elif n == "GetFileSize": r = os.fstat(files[arg(0)].fileno()).st_size
    elif n == "FlushFileBuffers": files[arg(0)].flush(); r = 1
    elif n == "CloseHandle":
        f = files.pop(arg(0), None); r = 1
        if hasattr(f, "close"): f.close()
    elif n == "DeleteFileW":
        try: os.remove(real(wstr(arg(0)))); r = 1
        except OSError: pass
    elif n == "CreateDirectoryW":
        try: os.mkdir(real(wstr(arg(0)))); r = 1
        except OSError: pass
    elif n == "GetFileAttributesW": p = real(wstr(arg(0))); r = 0xFFFFFFFF if not os.path.exists(p) else 0x10 if os.path.isdir(p) else 0x80
    elif n == "FindFirstFileW":
        d, _, pat = wstr(arg(0)).rpartition("\\")
        d = real(d); pat = pat.rstrip("*").lower()
        got = sorted(f for f in os.listdir(d) if f.lower().startswith(pat)) if os.path.isdir(d) else []
        if not got: r = 0xFFFFFFFF
        else: find_data(arg(1), d, got[0]); r = handle([d, got[1:]])
    elif n == "FindNextFileW":
        d, rest = files[arg(0)]
        if rest: find_data(arg(1), d, rest.pop(0)); r = 1
    elif n == "FindClose": files.pop(arg(0)); r = 1
    elif n == "wsprintfW":
        k = [2]

        def one(m): v = arg(k[0]); k[0] += 1; return wstr(v) if m.group(0) == "%s" else m.group(0) % v
        out = re.sub(r"%\d*[sdxu]", one, wstr(arg(1))); wput(arg(0), out); r = len(out)
    elif n == "CreateThread": assert not arg(2) & 3, "a thread begins at Thumb code"; born.append((arg(2), arg(3))); w32(arg(5), 0x500 + len(born)); r = handle(None)
    elif n in ("CeSetThreadPriority", "AddVectoredExceptionHandler", "FreeLibrary"): r = 1
    elif n == "LoadLibraryW": r = handle(wstr(arg(0)))
    elif n == "GetProcAddressW": r = stub(wstr(arg(1))); asked.add(wstr(arg(1)))
    # the network
    elif n in ("WSAStartup", "ioctlsocket"): pass
    elif n == "WSAGetLastError": r = Net.error
    elif n == "socket": r = 0x900 + len(Net.socks) * 4; Net.socks[r] = None; assert sum(1 for x in Net.socks.values() if x != "closed") == 1, "a socket was left open"
    elif n == "closesocket":
        s = Net.socks[arg(0)]; Net.socks[arg(0)] = "closed"
        if s and s["s"]: s["s"].close()
    elif n == "connect": r = connect()
    elif n == "getsockopt": w32(arg(3), Net.socks[u32(arg(2)) if False else arg(0)]["e"])
    elif n == "select":
        rd, wr, bad, tv = arg(1), arg(2), arg(3), arg(4)
        s = Net.socks[u32((wr or rd) + 4)]
        ms = u32(tv) * 1000 + u32(tv + 4) // 1000
        if wr:
            if s["s"]: w32(bad, 0); return pause("select", now + 5, None, lambda: 1)
            if s["e"] == 10061: w32(wr, 0); return pause("select", now + 5, None, lambda: 1)
            return pause("select", now + ms, None, lambda: 0)

        def end():
            if Net.silent or not select.select([s["s"]], [], [], 0)[0]: return 0
            w32(bad, 0); return 1
        def there(): return not Net.silent and bool(select.select([s["s"]], [], [], 0.02)[0])
        return pause("select", now + ms, there, end)
    elif n == "recv": d = Net.socks[arg(0)]["s"].recv(min(arg(2), 1777)); uc.mem_write(arg(1), d) if d else None; r = len(d)      # in small pieces
    elif n == "send": d = bytes(uc.mem_read(arg(1), min(arg(2), 100))); Net.socks[arg(0)]["s"].sendall(d); r = len(d)
    # the firewall, and the unit's network framework
    elif n == "FwpmEngineOpen0": assert u32(arg(3) + 24) == 1, "not a dynamic session"; w32(arg(4), 0x6000)
    elif n == "FwpmEngineClose0": Net.rule = 0
    elif n == "FwpmSubLayerAdd0": assert uc.mem_read(arg(1) + 40, 2) == b"\xff\xff"
    elif n == "FwpmFilterAdd0":
        a, c = arg(1), u32(arg(1) + 84)
        assert (u32(a + 24), u32(a + 80), u32(a + 88)) == (8, 2, 0x1002) and (u32(c + 20), u32(c + 24)) == (1, 6) and u32(c + 28 + 20) == 2, "the rule"
        Net.rule = u32(c + 28 + 24); w32(arg(3), 9, 0)
    elif n == "?GetInstance@QVICIFStreamCore@@SAPAV1@XZ": r = 0x7000F200
    elif n.startswith("?SetOnEventCallback@QVICIFStreamCore"): assert current is gui; Net.cb = arg(1); r = 1
    elif n.startswith("?SetOffEventCallback@QVICIFStreamCore"): r = 1
    elif n.startswith("?RequestStreamConnection"): t = arg(1); Net.url = bytes(uc.mem_read(u32(t), u32(t + 4))).decode(); assert (arg(2), arg(3)) == (1, 0); r = 1
    elif n.startswith("?RequestStreamControl"): Net.registered = "" if arg(1) else Net.url; r = 1
    # Qt
    elif n == "?fromWCharArray@QString@@SA?AV1@PBGH@Z": b = bytes(uc.mem_read(arg(1), 2 * arg(2))); a = alloc(len(b) + 2); uc.mem_write(a, b + b"\0\0"); w32(arg(0), a); r = arg(0)
    elif n == "??1QString@@QAA@XZ": a = u32(arg(0)); spare.setdefault(sizes.pop(a), []).append(a) if a in sizes else None
    elif n.startswith("?utf16@"): r = u32(arg(0))
    elif n.startswith("?fromLocalFile"): b = wstr(u32(arg(1))); a = alloc(2 * len(b) + 2); wput(a, b); w32(arg(0), a); r = arg(0)
    elif n.startswith("?setSource"): props["source"] = wstr(u32(arg(1)))
    elif n == "??0QVariant@@QAA@H@Z": w32(arg(0), 1, arg(1)); r = arg(0)
    elif n == "??0QVariant@@QAA@ABVQString@@@Z": w32(arg(0), 2, u32(arg(1))); r = arg(0)
    elif n.startswith("?setProperty"): v = arg(2); props[cstr(arg(1))] = s32(u32(v + 4)) if u32(v) == 1 else wstr(u32(v + 4)); r = 1
    elif n.startswith("?rootObject"): r = 0x7000F000
    elif n.startswith("?connect@"): links[cstr(arg(2))[1:]] = (arg(3), cstr(arg(4))[1:]); w32(arg(0), 1); r = arg(0)
    elif n.startswith("?startTimer"): timers[len(timers) + 1] = [arg(1), now + arg(1), arg(0)]; r = len(timers)
    elif n.startswith("?killTimer"): timers[arg(1)][1] = NEVER
    elif n.startswith("?timerId"): r = u32(arg(0))
    elif n.startswith("?show@QWindow"): shown = True
    elif n.startswith("?hide@QWindow"): shown = False
    elif n.startswith("?exec@"): return pause("exec", NEVER)
    elif n.startswith("?getWidgetAttribute@"): w32(arg(1), *layout); r = arg(1)
    elif n.startswith("?requestFullScreenView"): full_asked.append(now)
    elif n.startswith("?registerApp"): tiles.append(wstr(u32(arg(1))))
    elif n.startswith("?GetInstance@QVICIFHUInfo"): r = 0x7000F100
    elif n.startswith("?AddEventCallback@QVICIFHUInfo"): Car.hu = arg(1); r = 1
    elif n.startswith("??0"): r = arg(0)
    elif n.startswith(("?qInstall", "?setResizeMode", "?requestedFormat", "?setSamples", "?setFormat", "?resize", "?setColor", "?setClear", "??1", "?requestActivate", "?reportWill", "?reportDid", "?requestSwitch")): r = arg(0)
    else: raise SystemExit("no stand-in for " + n)
    uc.reg_write(R[0], r & 0xFFFFFFFF)


uc.hook_add(UC_HOOK_CODE, on_call, begin=STUBS, end=STUBS + 0xFFFFF - 0x200)
SCRATCH, ids, fails, all_threads = alloc(512), {}, [], []


def slot_id(receiver, name):
    meta = call(u32(u32(receiver)), receiver)
    strings, data = u32(meta + 4), u32(meta + 8)
    text = lambda i: bytes(uc.mem_read(strings + 16 * i + i32(strings + 16 * i + 12), i32(strings + 16 * i + 4))).decode()
    for i in range(u32(data + 16)):
        if text(u32(data + 4 * (u32(data + 20) + 5 * i))) + "()" == name: return i, u32(meta + 12)
    raise SystemExit("no slot " + name)


def emit(signal, *texts):
    receiver, slot = links[signal]
    if signal not in ids: ids[signal] = slot_id(receiver, slot)
    w32(SCRATCH, 0)
    for i, t in enumerate(texts): a = alloc(2 * len(t) + 2); wput(a, t); w32(SCRATCH + 64 + 4 * i, a); w32(SCRATCH + 4 + 4 * i, SCRATCH + 64 + 4 * i)
    call(ids[signal][1], receiver, 0, ids[signal][0], SCRATCH)


def advance(ms):
    global now
    end = now + ms
    while True:
        while born: t = Thread(*[born[0][0], (born[0][1],)], "thread %d" % len(all_threads)); born.pop(0); threads.append(t); all_threads.append(t)
        ran = False
        for t in list(threads):
            if t.wake <= now or (t.on and t.on()):
                then, t.on, t.then = t.then, None, None
                run(t, then() if then else None); ran = True
        for i, t in list(timers.items()):
            if t[1] <= now: t[1] = now + t[0]; w32(SCRATCH + 256, i); call(u32(u32(t[2]) + 4 * 6), t[2], SCRATCH + 256)
        if ran or born: now += .01; continue
        if now >= end: return
        now = max(now + .01, min([end] + [t.wake for t in threads if t.wake > now] + [t[1] for t in timers.values() if t[1] > now]))
        if any(t.on for t in threads if t.wake != NEVER): now = min(now, end)


def until(what, ms=20000):
    end = now + ms
    while now < end and not what(): advance(50)
    return bool(what())


def place(state):
    global layout
    layout = {2: (0, 0, 0, 0, 0, 0, 2), 3: (8, 320, 748, 576, 8, 499, 3), 4: (10, 56, 748, 856, 10, 56, 4)}[state]
    emit("notifyWillSetWidgetState()"); advance(100); emit("notifyDidSetWidgetState()")


def check(what, ok, detail=""):
    print(("ok    " if ok else "FAIL  ") + what + ("" if ok else "  -> %s" % (detail,)), flush=True)
    if not ok: fails.append(what)


def the_log(): d = os.path.join(DATA, "logs"); return "".join(open(os.path.join(d, f), encoding="latin-1").read() for f in sorted(os.listdir(d)))


def stick(*lines):
    d = os.path.join(UNIT, "UH1", "Rulla"); os.makedirs(d, exist_ok=True)
    open(os.path.join(d, "settings.txt"), "w", newline="").write("".join(x + "\r\n" for x in lines))


def unplug(): shutil.rmtree(os.path.join(UNIT, "UH1")); advance(6000)
def device(i): return next(d for d in json.loads(props["home"])["devices"] if d["id"] == i)


def ask(path, body, wait=20000):
    before = props.get("replies", 0)
    emit("ask(QString,QString)", path, json.dumps(body))
    until(lambda: props.get("replies", 0) != before, wait)
    return json.loads(props.get("reply", "{}"))


server = subprocess.Popen(["node", os.path.join(HERE, "tests", "home-server.mjs")], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8")
try:
    there = json.loads(server.stdout.readline())


    def at_home(i): server.stdin.write(i + "\n"); server.stdin.flush(); return json.loads(server.stdout.readline())


    closed = socket.socket(); closed.bind(("127.0.0.1", 0)); nobody = closed.getsockname()[1]; closed.close()
    PORT, KEY = there["port"], there["key"]
    layout = (8, 320, 748, 576, 8, 499, 3)
    cmd = alloc(256); wput(cmd, '0x00000004 0x000000e6 "" "" 0:3:1:0:0x0a:2')
    gui = Thread(base + entry, (1, 0, cmd), "window"); all_threads.append(gui)
    check("start-up reaches the event loop", run(gui) == "exec")
    check("the page is the app's own", props["source"].endswith("\\app\\qml\\main.qml"), props)
    advance(2000)
    check("the window is shown in its place", shown and (props["safeX"], props["freeY"], props["layoutState"]) == (8, 499, 3), props)
    check("nothing is set up, and nothing is asked", props["link"] == 0 and not Net.tried)
    check("no word of the car yet", props["driving"] == -1)

    stick("address = 192.168.178.20", "key = kaputt!")
    advance(6000)
    check("a file that is not complete is not taken", props["link"] == 0 and not os.path.exists(os.path.join(DATA, "settings.txt")))
    unplug()
    Net.hosts = {"192.168.178.20": PORT, "192.168.56.1": nobody}
    stick("address = 192.168.56.1", "address = 192.168.178.20", "port = %d" % PORT, "key = " + KEY)
    check("the stick sets it up, the second address answers", until(lambda: props["link"] == 2) and Net.tried[:2] == ["192.168.56.1", "192.168.178.20"], (props.get("problem"), Net.tried))
    unplug()
    n = len(Net.tried); advance(3500)
    check("after that only the good one is asked", set(Net.tried[n:]) == {"192.168.178.20"}, Net.tried[n:])
    home = json.loads(props["home"])
    check("the home arrives whole, umlauts too", len(home["devices"]) == 17 and any(d["room"] == "K\u00fcche" for d in home["devices"]))

    check("a lamp", ask("/devices/demo%3Awz-decke/set", {"brightness": 60}) == {} and at_home("demo:wz-decke")["on"] is True and at_home("demo:wz-decke")["brightness"] == 60, props["reply"])
    check("the page has the new state at once", device("demo:wz-decke")["state"]["brightness"] == 60)
    check("a scene", ask("/scenes/%s/run" % home["scenes"][-1]["id"], {}) == {} and at_home("demo:wz-decke")["on"] is False)
    r = ask("/devices/demo%3Aflur-tuer/set", {"locked": False})
    check("a door does not open from the car", "Aufschlie\u00dfen" in r["error"]["message"] and at_home("demo:flur-tuer")["locked"] is True, r)
    n = len(Net.tried)
    r = ask("/devices/x y/set", {}, 2000)
    check("a path that would break the request is not sent", "error" in r and all(t != "x" for t in Net.tried), r)

    car = lambda restricted: call(u32(u32(Car.hu) + 8), Car.hu, 2, restricted)
    car(1); advance(300)
    check("the page hears that it drives", props["driving"] == 1)
    r = ask("/devices/demo%3Awz-decke/set", {"on": True}, 3000)
    check("while driving nothing is sent, whatever the page says", "error" in r and at_home("demo:wz-decke")["on"] is False, r)
    car(0); advance(300); check("it stands again", props["driving"] == 0)

    Net.cut = True
    check("out of the Wi-Fi: it says so", until(lambda: props["link"] == 3) and "WLAN" in props["problem"], props["problem"])
    r = ask("/devices/demo%3Awz-decke/set", {"on": True})
    Net.cut = False
    check("a wish without a connection is given up", "keine Verbindung" in r["error"]["message"], r)
    check("back in the Wi-Fi it finds home again", until(lambda: props["link"] == 2, 30000))
    advance(5000); check("and does not switch late", at_home("demo:wz-decke")["on"] is False)
    Net.silent = True; n = len(Net.tried)
    r = ask("/devices/demo%3Asz-nacht/set", {"on": True}, 40000)
    check("no answer: it does not claim to know", "nicht sicher" in r["error"]["message"], r)
    Net.silent = False; until(lambda: props["link"] == 2)

    Net.registered, Net.wants = "", "https://192.168.178.20:443/"
    check("a firewall that wants the address registered", until(lambda: props["link"] == 3, 100) or until(lambda: Net.registered == Net.wants and props["link"] == 2, 40000), (props["problem"], Net.url))
    Net.registered, Net.wants = "", "http://192.168.178.20:%d/" % PORT
    check("or only with the port", until(lambda: Net.registered == Net.wants and props["link"] == 2, 60000), (props["problem"], Net.url))
    Net.wants = "never"
    check("a firewall that never opens is named", until(lambda: props["link"] == 3 and "Firewall" in props["problem"], 60000), props["problem"])
    Net.wants = None; until(lambda: props["link"] == 2, 30000)

    n = len(full_asked); emit("fullScreenAsked()"); check("full screen", len(full_asked) == n + 1)
    place(4); advance(500); check("the whole place", (props["safeY"], props["safeHeight"], props["layoutState"]) == (56, 856, 4))
    place(2); advance(500); n = len(Net.tried); advance(10000)
    check("put away: hidden, named on its tile, and quiet", not shown and tiles[-1] == "Rulla" and len(Net.tried) == n, (shown, tiles, len(Net.tried) - n))
    Net.silent = True; place(3); check("back, and it asks at once", until(lambda: len(Net.tried) > n, 1500) and shown)
    advance(300); check("what it knew is not shown as true meanwhile", props["link"] == 1, props["link"]); Net.silent = False; until(lambda: props["link"] == 2)
    n = len(Net.tried); emit("retry()"); check("search again does so", until(lambda: len(Net.tried) > n, 100))
    until(lambda: props["link"] == 2); advance(200)
    emit("ask(QString,QString)", "/devices/demo%3Aflur-tuer/set", '{"locked":false}'); emit("ask(QString,QString)", "/devices/demo%3Awz-decke/set", '{"on":true}')
    n, beat = props["replies"], timers[1][1]; timers[1][1] = now + 3000; advance(2900); timers[1][1] = now; advance(500)
    check("a good answer does not hide the error before it", "Aufschlie\u00dfen" in props["reply"] and at_home("demo:wz-decke")["on"] is True, props["reply"])

    stick("address = 192.168.178.20", "port = %d" % PORT, "key = " + "x" * 32)
    check("a wrong key is named", until(lambda: "passt nicht" in props["problem"]), props["problem"]); unplug()
    stick("address = 192.168.178.20", "port = %d" % nobody, "key = " + KEY); Net.hosts["192.168.178.20"] = nobody
    check("a computer without Rulla is named", until(lambda: "l\u00e4uft dort nicht" in props["problem"]), props["problem"])

    log = the_log()
    check("the log keeps key and addresses to itself", KEY not in log and "192.168" not in log and "Haust" not in log)
    check("so does the one all apps share", KEY not in open(os.path.join(UNIT, "HDD3", "homebrew", "logs", "Rulla", "view.log"), encoding="latin-1").read())
    check("no block was written beyond its end", not fences(), fences())
    check("no error in the log but those made here", not [x for x in log.splitlines() if "ERROR" in x and "[stick]" not in x and "[settings]" not in x and "a wish" not in x], [x for x in log.splitlines() if "ERROR" in x])
    print("      stacks: " + ", ".join("%s %d kB" % (t.name, t.used() // 1024 + 1) for t in all_threads))
finally:
    server.stdin.write("end\n"); server.stdin.flush(); server.wait(10)
print("%d failed" % len(fails) if fails else "all good on the " + CPU, flush=True)
sys.exit(1 if fails else 0)
