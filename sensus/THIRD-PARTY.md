# Herkunft und Lizenzen

Die Sensus-App in diesem Ordner steht unter der **GNU GPL 3.0** (siehe `LICENSE`), weil sie auf Code unter dieser Lizenz aufbaut.
Der Rulla-Server außerhalb dieses Ordners steht unter der MIT-Lizenz. Beide sprechen nur über HTTP miteinander.

Quellcode zu jeder Version: <https://github.com/Julianhockeyfan/homebrew-rulla/tree/main/sensus>

| Teil | Herkunft | Lizenz |
|---|---|---|
| `src/` (außer `settings.c`), `ihu/*.*`, `build.py`, `tests/` | [SensusAndroidAutoPlus](https://github.com/aaayd/SensusAndroidAutoPlus), dort aus Homebrew (SPAppstore) und RemoteLogger; für Rulla gekürzt und umgebaut im Dezember 2026 | GPL-3.0 |
| Ablauf mit der Oberfläche des Autos | nach [sensus-sdk](https://github.com/sls13n/sensus-sdk) von sls13n | siehe dort |
| `ihu/openihu/` | [OpenIHU](https://github.com/x119/OpenIHU) von X119 | MIT, siehe `ihu/openihu/LICENSE` |
| `src/settings.c`, `qml/`, Bilder | Rulla | GPL-3.0 |

Rulla ist ein unabhängiges Projekt und steht in keiner Verbindung zu Volvo Cars.
