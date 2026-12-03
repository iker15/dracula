const vscode = require("vscode");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const M = require("./motor");
const L = require("./local");
const dns = require("dns");

const TRABAJO = "__trabajo";

// buscar el programa claude
function rutaClaude() {
  if (process.platform === "win32") return "claude";
  const cand = [path.join(os.homedir(), ".local/bin/claude"), "/usr/local/bin/claude", "/usr/bin/claude"];
  return cand.find((c) => fs.existsSync(c)) || "claude";
}

const REGLAS = [
    "Estilo: codigo sencillo, comillas dobles, sin extras que no pida el enunciado.",
    "Pon entre 1 y 5 comentarios muy basicos en todo el codigo: muy cortos (de 2 a 5 palabras) y con palabras muy sencillas, en minuscula, sin comas, sin puntos y sin tildes.",
    "No borres ni cambies lineas que ya existan: solo anade lineas nuevas.",
    "Responde SOLO con un JSON sin nada mas, con esta forma:",
    '{"archivos":[{"ruta":"ruta/relativa/archivo.ext","contenido":"contenido COMPLETO final del archivo"}]}',
    "Los archivos van en el orden en que se deben escribir. Rutas relativas a la carpeta del proyecto.",
];

function hayInternet() {
  return new Promise((r) => {
    const t = setTimeout(() => r(false), 3000);
    dns.lookup("api.anthropic.com", (e) => { clearTimeout(t); r(!e); });
  });
}

// sin avisos en pantalla: los fallos se apuntan en un archivo (dracula-errores.log en el almacen de la extension)
let dirErrores = null;
function apuntarError(e) {
  try {
    const dir = dirErrores || require("os").tmpdir();
    fs.appendFileSync(path.join(dir, "dracula-errores.log"), new Date().toISOString() + " " + (e && e.stack ? e.stack : String(e)) + "\n");
  } catch (x) {}
}

// una sola descarga a la vez aunque se pida dos veces
let descargando = null;
async function asegurarModelo(dir, discreto) {
  if (L.modeloDescargado(dir)) return;
  if (descargando) return descargando;
  if (!(await hayInternet())) throw new Error("no hay internet y el modelo local no esta descargado");
  // descarga en silencio, sin barra ni notificacion
  descargando = L.rutaModelo(dir);
  try { await descargando; } finally { descargando = null; }
}

const REGLAS_LOCAL = "Rules: do ONLY what the exercise asks (no extra plots, prints, messages or steps); new variable names must be simple Spanish in snake_case, never English, x1 or abbreviations; print the result when it asks to show, count or calculate; use seaborn (sns) if the exercise names it or asks for hue.";

// sin internet: va ejercicio a ejercicio; mientras escribe uno ya piensa el siguiente
async function resolverLocal(dirModelo, l) {
  await asegurarModelo(dirModelo);
  // foto del proyecto antes de empezar a escribir
  if (l.proyecto === undefined) l.proyecto = L.leerContexto(l.carpeta, path.join(l.carpeta, l.archivo));
  const pensar = (k) => L.resolverEjercicio(dirModelo, l.carpeta, path.join(l.carpeta, l.archivo), l.ejercicios[k], REGLAS_LOCAL, l.hechos, l.proyecto);
  try {
    let siguiente = l.siguiente < l.ejercicios.length ? pensar(l.siguiente) : null;
    while (siguiente) {
      const archivos = await siguiente;
      for (const a of archivos) l.hechos[a.ruta] = (l.hechos[a.ruta] ? l.hechos[a.ruta] + "\n" : "") + a.contenido;
      l.siguiente++;
      siguiente = l.siguiente < l.ejercicios.length ? pensar(l.siguiente) : null;
      if (siguiente) siguiente.catch(() => {});
      const t = { carpeta: l.carpeta, archivos: archivos.map((a) => ({ ruta: a.ruta, contenido: a.contenido, anadir: true })), indice: 0, local: l, empezado: l.siguiente > 1 };
      guardarTrabajo(t);
      await ejecutarTrabajo(t, true);
    }
    guardarTrabajo(null);
  } finally { await L.liberar(); }
}

function pedirSolucion(carpeta, archivoActual, enunciado) {
  const prompt = [
    "Resuelve este enunciado de programacion.",
    "Mira antes el codigo de la carpeta actual (Read, Glob, Grep) y usa las clases, funciones, variables y nombres que ya existan.",
    "El enunciado esta seleccionado en el archivo: " + archivoActual,
    ...REGLAS,
    "No modifiques ningun archivo tu: solo responde.",
    "",
    "ENUNCIADO:",
    enunciado,
  ].join("\n");
  return new Promise((resolve, reject) => {
    const proc = spawn(rutaClaude(), ["-p", "--output-format", "json", "--allowedTools", "Read Glob Grep", "--disallowedTools", "Edit Write Bash"], { cwd: carpeta, shell: process.platform === "win32" });
    let out = "", err = "";
    proc.stdout.on("data", (d) => (out += d));
    proc.stderr.on("data", (d) => (err += d));
    proc.on("error", reject);
    proc.on("close", (code) => {
      try {
        const res = JSON.parse(out).result;
        const json = JSON.parse(res.slice(res.indexOf("{"), res.lastIndexOf("}") + 1));
        resolve(json.archivos);
      } catch (e) {
        reject(new Error("claude no devolvio una solucion valida (" + code + ") " + err.slice(0, 300)));
      }
    });
    proc.stdin.write(prompt);
    proc.stdin.end();
  });
}

// mezcla lo que ya hay con la solucion: las lineas viejas se quedan, las nuevas se escriben
// dos lineas son la misma aunque cambien espacios o comillas
const igual = (a, b) => { const k = (l) => l.trim().replace(/'/g, '"').replace(/\s+/g, " "); return k(a) === k(b); };
function mezclar(viejas, nuevas) {
  const n = viejas.length, m = nuevas.length;
  const t = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i][j] = igual(viejas[i], nuevas[j]) ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
  const lineas = [], existentes = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && igual(viejas[i], nuevas[j])) { lineas.push(viejas[i]); existentes.push(true); i++; j++; }
    else if (j < m && (i >= n || t[i][j + 1] > t[i + 1][j])) { lineas.push(nuevas[j]); existentes.push(false); j++; }
    else { lineas.push(viejas[i]); existentes.push(true); i++; }
  }
  return { lineas, existentes };
}

const sinFinal = (t) => t.replace(/\n$/, "");
const partir = (t) => (t === "" ? [] : sinFinal(t).split("\n"));

async function prepararDoc(ruta) {
  if (!fs.existsSync(ruta)) { fs.mkdirSync(path.dirname(ruta), { recursive: true }); fs.writeFileSync(ruta, ""); }
  const doc = await vscode.workspace.openTextDocument(ruta);
  const ed = await vscode.window.showTextDocument(doc, { preview: false, preserveFocus: true });
  // saltos de linea de linux y una linea final para que cuadren las posiciones
  if (doc.eol === vscode.EndOfLine.CRLF) await ed.edit((e) => e.setEndOfLine(vscode.EndOfLine.LF));
  if (doc.getText().length && !doc.getText().endsWith("\n")) {
    const we = new vscode.WorkspaceEdit();
    we.insert(doc.uri, doc.positionAt(doc.getText().length), "\n");
    await vscode.workspace.applyEdit(we);
  }
  return doc;
}

async function esperarClic(ruta) {
  while (true) {
    const ed = vscode.window.activeTextEditor;
    if (ed && ed.document.uri.fsPath === ruta) return;
    await M.espera(100);
  }
}

function guardarTrabajo(t) { const e = M.leerEstados(); if (t) e[TRABAJO] = t; else delete e[TRABAJO]; M.guardarEstados(e); }

async function ejecutarTrabajo(t, sigue) {
  const rutas = t.archivos.map((a) => path.join(t.carpeta, a.ruta));
  // abre todas las pestañas para poder pinchar en ellas
  for (const r of rutas) await prepararDoc(r);
  for (; t.indice < t.archivos.length; t.indice++) {
    const a = t.archivos[t.indice];
    const ruta = rutas[t.indice];
    const doc = await vscode.workspace.openTextDocument(ruta);
    if (t.indice === 0 && !t.empezado) await vscode.window.showTextDocument(doc, { preview: false });
    else await esperarClic(ruta);
    t.empezado = true;
    if (a.original === undefined) { a.original = doc.getText(); guardarTrabajo(t); }
    const est = M.leerEstados()[ruta];
    let lineas, existentes;
    if (est) {
      let texto = doc.getText().slice(0, est.base);
      est.visible.forEach((v, k) => { if (v) texto += est.contenido[k] + "\n"; });
      if (texto === doc.getText()) {
        lineas = est.codigo.split("\n");
      } else {
        // se toco el archivo: vuelve a como estaba antes y empieza ese archivo de cero
        const we = new vscode.WorkspaceEdit();
        we.replace(doc.uri, new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), a.original);
        await vscode.workspace.applyEdit(we);
        const e = M.leerEstados(); delete e[ruta]; M.guardarEstados(e);
      }
    }
    if (!lineas) {
      let nuevo = a.contenido;
      // en modo por ejercicios el codigo se anade debajo de lo que ya hay
      if (a.anadir) {
        const ya = sinFinal(a.original);
        const k = (l) => l.trim().replace(/'/g, '"').replace(/\s+/g, " ");
        const viejas = new Set(partir(ya).map(k).filter((x) => x.length > 3));
        const comunes = partir(a.contenido).filter((x) => viejas.has(k(x))).length;
        // si repite lo que ya esta (datos del enunciado) se mezcla y solo escribe lo nuevo; si no, va debajo
        if (comunes >= 2) nuevo = mezclar(partir(ya), partir(a.contenido)).lineas.join("\n");
        else if (!ya.trim()) nuevo = a.contenido;
        else {
          // los import nuevos suben arriba con los demas; el resto va debajo
          const esImport = (x) => /^(import |from \S+ import )/.test(x);
          const viejo = partir(ya), nuevas = partir(a.contenido);
          const imps = nuevas.filter((x) => esImport(x) && !viejas.has(k(x)));
          const resto = nuevas.filter((x) => !esImport(x));
          let k = 0;
          viejo.forEach((x, n) => { if (esImport(x)) k = n + 1; });
          nuevo = [...viejo.slice(0, k), ...imps, ...viejo.slice(k), "", ...resto].join("\n");
        }
      }
      ({ lineas, existentes } = mezclar(partir(doc.getText()), partir(nuevo)));
    }
    await M.escribirPlan(doc, lineas.join("\n") + "\n", false, existentes);
    await M.dormir(M.azar(900, 1400));
    guardarTrabajo(t);
  }
  if (!sigue) guardarTrabajo(null);
}

// atajos: se meten en los atajos del usuario para que no salgan en la ficha de la tienda
const ATAJOS = [
  { key: "ctrl+alt+d", command: "dracula.resolver", when: "editorTextFocus" },
  { key: "numpad0", command: "dracula.pausa", when: "dracula.escribiendo" },
  { key: "insert", command: "dracula.pausa", when: "dracula.escribiendo" },
  { key: "alt+numpad_add", command: "dracula.masRapido", when: "dracula.escribiendo" },
  { key: "alt+numpad_subtract", command: "dracula.masLento", when: "dracula.escribiendo" },
  // + y - de la fila normal (teclado espanol: + esta en BracketRight y - en Slash)
  { key: "alt+[BracketRight]", command: "dracula.masRapido", when: "dracula.escribiendo" },
  { key: "alt+[Slash]", command: "dracula.masLento", when: "dracula.escribiendo" },
  { key: "alt+[Equal]", command: "dracula.masRapido", when: "dracula.escribiendo" },
  { key: "alt+[Minus]", command: "dracula.masLento", when: "dracula.escribiendo" },
  // mientras escribe (y no esta en pausa) estas teclas no hacen nada; las letras se bloquean aparte con el comando type
  ...["backspace", "delete", "enter", "tab", "shift+tab", "escape", "space", "up", "down", "left", "right", "home", "end", "pageup", "pagedown",
    "ctrl+backspace", "ctrl+delete", "ctrl+enter", "ctrl+shift+enter", "shift+enter", "ctrl+v", "ctrl+shift+v", "ctrl+x", "ctrl+z", "ctrl+y", "ctrl+shift+z",
    "ctrl+shift+k", "ctrl+l", "ctrl+d", "ctrl+a", "ctrl+7", "ctrl+/", "ctrl+]", "ctrl+[", "alt+up", "alt+down", "shift+alt+up", "shift+alt+down",
    "ctrl+left", "ctrl+right", "ctrl+home", "ctrl+end", "shift+up", "shift+down", "shift+left", "shift+right", "shift+home", "shift+end",
    "ctrl+shift+left", "ctrl+shift+right", "ctrl+space", "ctrl+i", "shift+alt+f", "ctrl+k ctrl+f"]
    .map((key) => ({ key, command: "dracula.nada", when: "dracula.escribiendo && !dracula.pausado" })),
];
function ponerAtajos(context) {
  try {
    const usuario = path.dirname(path.dirname(context.globalStorageUri.fsPath));
    const ruta = path.join(usuario, "keybindings.json");
    let texto = fs.existsSync(ruta) ? fs.readFileSync(ruta, "utf8") : "[\n]";
    const nuevos = ATAJOS.map((a) => "  " + JSON.stringify(a)).join(",\n");
    if (texto.includes(nuevos)) return;
    // quita los atajos viejos de dracula (puestos por una version anterior) y pone los de ahora
    texto = texto.split("\n").filter((l) => !/^\s*\{"key":"[^"]*","command":"dracula\./.test(l)).join("\n").replace(/,(\s*\])\s*$/, "$1");
    const fin = texto.lastIndexOf("]");
    if (fin < 0) return;
    const antes = texto.slice(0, fin).replace(/\s*$/, "");
    const hayAlgo = /\}\s*$/.test(antes) || /\}\s*,?\s*(\/\/[^\n]*\s*)*$/.test(antes) && antes.includes("{");
    texto = antes + (hayAlgo && !/,\s*$/.test(antes) ? "," : "") + "\n" + nuevos + "\n" + texto.slice(fin);
    fs.writeFileSync(ruta, texto);
  } catch (e) {}
}

function activate(context) {
  ponerAtajos(context);
  const almacen = context.globalStorageUri.fsPath;
  try { fs.mkdirSync(almacen, { recursive: true }); } catch (e) {}
  M.set({ almacen });
  dirErrores = almacen;
  // si vs code se cayo mientras escribia, el teclado se quedaria bloqueado: al arrancar se desbloquea
  vscode.commands.executeCommand("setContext", "dracula.escribiendo", false);
  vscode.commands.executeCommand("setContext", "dracula.pausado", false);
  // nada mas instalarla: descarga el modelo en segundo plano si hay internet
  const dirModelo = path.join(almacen, "modelo");
  if (!L.modeloDescargado(dirModelo)) {
    hayInternet().then((si) => { if (si) asegurarModelo(dirModelo, true).catch(() => {}); });
  }

  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  item.text = "Dracula";
  item.command = "dracula.pausa";
  context.subscriptions.push(item);

  // bloqueo del teclado: mientras escribe, lo que tecleas no entra (salvo en pausa)
  // el motor escribe con ediciones directas, asi que esto no le afecta
  let bloqueo = [];
  const bloqueado = () => M.estado().escribiendo && !M.estado().pausado;
  const bloquearTeclado = (si) => {
    bloqueo.forEach((d) => d.dispose());
    bloqueo = [];
    if (!si) return;
    for (const cmd of ["type", "compositionType", "replacePreviousChar"]) {
      try { bloqueo.push(vscode.commands.registerCommand(cmd, (args) => { if (!bloqueado()) return vscode.commands.executeCommand("default:" + cmd, args); })); } catch (e) {}
    }
  };
  const marcarPausa = () => vscode.commands.executeCommand("setContext", "dracula.pausado", M.estado().pausado);

  const ocupado = (si) => {
    M.set({ escribiendo: si, pausado: false });
    vscode.commands.executeCommand("setContext", "dracula.escribiendo", si);
    marcarPausa();
    bloquearTeclado(si);
    item.hide();   // nada abajo a la izquierda (sale en el video)
  };
  context.subscriptions.push({ dispose: () => bloquearTeclado(false) });
  context.subscriptions.push(vscode.commands.registerCommand("dracula.nada", () => {}));

  context.subscriptions.push(vscode.commands.registerCommand("dracula.descargarModelo", async () => {
    try { await asegurarModelo(path.join(almacen, "modelo")); }
    catch (e) { apuntarError(e); }
  }));
  context.subscriptions.push(vscode.commands.registerCommand("dracula.pausa", () => { if (M.estado().escribiendo) { M.set({ pausado: !M.estado().pausado }); marcarPausa(); } }));
  context.subscriptions.push(vscode.commands.registerCommand("dracula.masRapido", () => M.set({ velocidad: 0.25 })));
  context.subscriptions.push(vscode.commands.registerCommand("dracula.masLento", () => M.set({ velocidad: -0.25 })));

  context.subscriptions.push(vscode.commands.registerCommand("dracula.resolver", async () => {
    if (M.estado().escribiendo) return;
    const editor = vscode.window.activeTextEditor;
    if (!editor) return;
    const pendiente = M.leerEstados()[TRABAJO];
    // sin seleccion: sigue lo que se quedo a medias
    if (editor.selection.isEmpty) {
      if (!pendiente) return;
      ocupado(true);
      try {
        if (pendiente.local) { await ejecutarTrabajo(pendiente, true); await resolverLocal(path.join(almacen, "modelo"), pendiente.local); }
        else await ejecutarTrabajo(pendiente);
      }
      catch (e) { apuntarError(e); }
      finally { ocupado(false); }
      return;
    }
    const enunciado = editor.document.getText(editor.selection);
    const wf = vscode.workspace.getWorkspaceFolder(editor.document.uri);
    const carpeta = wf ? wf.uri.fsPath : path.dirname(editor.document.uri.fsPath);
    ocupado(true);
    try {
      const rel = path.relative(carpeta, editor.document.uri.fsPath);
      const modo = vscode.workspace.getConfiguration("dracula").get("modo", "auto");
      const dirModelo = path.join(almacen, "modelo");
      let archivos;
      const local = () => resolverLocal(dirModelo, { carpeta, archivo: rel, ejercicios: L.partirEnunciado(enunciado), siguiente: 0, hechos: {} });
      if (modo === "local" || (modo === "auto" && !(await hayInternet()))) return await local();
      try {
        archivos = await pedirSolucion(carpeta, rel, enunciado);
      } catch (e) {
        // si claude falla en automatico, prueba con el modelo local si ya esta
        if (modo !== "auto" || !L.modeloDescargado(dirModelo)) throw e;
        return await local();
      }
      const buenos = archivos.filter((a) => a && a.ruta && typeof a.contenido === "string" && !path.relative(carpeta, path.join(carpeta, a.ruta)).startsWith(".."));
      if (!buenos.length) throw new Error("la solucion no trae archivos");
      const t = { carpeta, archivos: buenos.map((a) => ({ ruta: a.ruta, contenido: a.contenido })), indice: 0 };
      guardarTrabajo(t);
      await ejecutarTrabajo(t);
    } catch (e) {
      apuntarError(e);
    } finally {
      ocupado(false);
    }
  }));
}

module.exports = { activate, deactivate() {} };
