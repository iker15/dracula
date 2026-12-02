# Dracula

Extension de VS Code: seleccionas un enunciado, pulsas Ctrl+Alt+D y la IA lo resuelve escribiendo el codigo poco a poco.

- Con internet usa Claude (Claude Code instalado y con sesion iniciada).
- Sin internet usa un modelo local (Qwen2.5-Coder 3B) que se descarga una vez con "Dracula: descargar modelo".

## Atajos
- Ctrl+Alt+D: resolver el enunciado seleccionado (sin seleccion: seguir lo que se quedo a medias)
- 0 del numerico: pausar / seguir
- + / - del numerico: mas rapido / mas lento

## Instalar
Descarga el .vsix de Releases y en VS Code: Extensiones > ... > Instalar desde VSIX.
