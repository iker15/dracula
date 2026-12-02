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
    "Estilo: codigo sencillo de alumno, comillas dobles, sin extras que no pida el enunciado.",
    "Pon entre 1 y 5 comentarios muy basicos en todo el codigo: en minuscula, sin comas, sin puntos y sin tildes.",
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

async function asegurarModelo(dir) {
  if (L.modeloDescargado(dir)) return;
  if (!(await hayInternet())) throw new Error("no hay internet y el modelo local no esta descargado");
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Dracula: descargando modelo" }, async (prog) => {
    let ultimo = 0;
    await L.rutaModelo(dir, (d, t) => {
      const p = Math.floor((d / t) * 100);
      if (p > ultimo) { prog.report({ increment: p - ultimo, message: p + "%" }); ultimo = p; }
    });
  });
}

async function pedirLocal(dir, carpeta, archivoActual, enunciado) {
  await asegurarModelo(dir);
  const instr = ["Eres un programador que resuelve enunciados de un alumno de 2o DAW usando el codigo que te pasen del proyecto (sus clases, funciones y variables).", ...REGLAS].join("\n");
  try { return await L.resolverLocal(dir, carpeta, path.join(carpeta, archivoActual), enunciado, instr); }
  finally { await L.liberar(); }
}

function pedirSolucion(carpeta, archivoActual, enunciado) {
  const prompt = [
    "Resuelve este enunciado de programacion de un alumno de 2o DAW.",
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
function mezclar(viejas, nuevas) {
  const n = viejas.length, m = nuevas.length;
  const t = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i][j] = viejas[i] === nuevas[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
  const lineas = [], existentes = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && viejas[i] === nuevas[j]) { lineas.push(viejas[i]); existentes.push(true); i++; j++; }
    else if (j < m && (i >= n || t[i][j + 1] >= t[i + 1][j])) { lineas.push(nuevas[j]); existentes.push(false); j++; }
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

async function ejecutarTrabajo(t) {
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
    if (!lineas) ({ lineas, existentes } = mezclar(partir(doc.getText()), partir(a.contenido)));
    await M.escribirPlan(doc, lineas.join("\n") + "\n", false, existentes);
    await M.dormir(M.azar(900, 1400));
    guardarTrabajo(t);
  }
  guardarTrabajo(null);
}

function activate(context) {
  const almacen = context.globalStorageUri.fsPath;
  try { fs.mkdirSync(almacen, { recursive: true }); } catch (e) {}
  M.set({ almacen });

  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  item.text = "Dracula";
  item.command = "dracula.pausa";
  context.subscriptions.push(item);

  const ocupado = (si) => {
    M.set({ escribiendo: si, pausado: false });
    vscode.commands.executeCommand("setContext", "dracula.escribiendo", si);
    if (si) item.show(); else item.hide();
  };

  context.subscriptions.push(vscode.commands.registerCommand("dracula.descargarModelo", async () => {
    try { await asegurarModelo(path.join(almacen, "modelo")); vscode.window.showInformationMessage("Dracula: modelo listo para usar sin internet"); }
    catch (e) { vscode.window.showErrorMessage("Dracula: " + e.message); }
  }));
  context.subscriptions.push(vscode.commands.registerCommand("dracula.pausa", () => { if (M.estado().escribiendo) M.set({ pausado: !M.estado().pausado }); }));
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
      try { await ejecutarTrabajo(pendiente); }
      catch (e) { vscode.window.showErrorMessage("Dracula: " + e.message); }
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
      if (modo === "local" || (modo === "auto" && !(await hayInternet()))) {
        archivos = await pedirLocal(dirModelo, carpeta, rel, enunciado);
      } else {
        try {
          archivos = await pedirSolucion(carpeta, rel, enunciado);
        } catch (e) {
          // si claude falla en automatico, prueba con el modelo local si ya esta
          if (modo !== "auto" || !L.modeloDescargado(dirModelo)) throw e;
          archivos = await pedirLocal(dirModelo, carpeta, rel, enunciado);
        }
      }
      const buenos = archivos.filter((a) => a && a.ruta && typeof a.contenido === "string" && !path.relative(carpeta, path.join(carpeta, a.ruta)).startsWith(".."));
      if (!buenos.length) throw new Error("la solucion no trae archivos");
      const t = { carpeta, archivos: buenos.map((a) => ({ ruta: a.ruta, contenido: a.contenido })), indice: 0 };
      guardarTrabajo(t);
      await ejecutarTrabajo(t);
    } catch (e) {
      vscode.window.showErrorMessage("Dracula: " + e.message);
    } finally {
      ocupado(false);
    }
  }));
}

module.exports = { activate, deactivate() {} };
