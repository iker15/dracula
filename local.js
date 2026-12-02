// modo sin internet: modelo de ia en el propio pc con node-llama-cpp
const fs = require("fs");
const path = require("path");

const MODELO = "hf:bartowski/Qwen2.5-Coder-3B-Instruct-GGUF:Q4_K_M";
const IGNORAR = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", ".vscode", ".idea", "vendor"]);
const BINARIOS = /\.(zip|rar|7z|tar|gz|png|jpe?g|gif|webp|ico|pdf|mp[34]|exe|dll|so|class|jar|pyc|gguf|lock)$/i;
const MAX_TOTAL = 20000;

let llama = null, modelo = null;
const lib = () => import("node-llama-cpp");

async function rutaModelo(dir, alProgreso) {
  const { resolveModelFile } = await lib();
  return resolveModelFile(MODELO, { directory: dir, cli: false, onProgress: alProgreso ? ({ totalSize, downloadedSize }) => alProgreso(downloadedSize, totalSize) : undefined });
}

// lo hay ya descargado?
function modeloDescargado(dir) {
  try { return fs.readdirSync(dir).some((f) => f.endsWith(".gguf") && !f.endsWith(".ipull")); } catch (e) { return false; }
}

// solo lee las carpetas cuyo nombre empieza por d minuscula
function leerContexto(carpeta, archivoActual) {
  const trozos = [];
  let total = 0;
  const meter = (ruta) => {
    if (total > MAX_TOTAL || BINARIOS.test(ruta)) return;
    let t;
    try { if (fs.statSync(ruta).size > 60000) return; t = fs.readFileSync(ruta, "utf8"); } catch (e) { return; }
    if (t.includes("\u0000")) return;
    const rel = path.relative(carpeta, ruta).split(path.sep).join("/");
    trozos.push("### " + rel + "\n" + t);
    total += t.length;
  };
  const recorrer = (dir, dentro) => {
    let items = [];
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const it of items) {
      if (IGNORAR.has(it.name)) continue;
      const r = path.join(dir, it.name);
      if (it.isDirectory()) recorrer(r, dentro || it.name.startsWith("d"));
      else if (dentro) meter(r);
    }
  };
  recorrer(carpeta, false);
  if (archivoActual) meter(archivoActual);
  return trozos.join("\n\n");
}

// parte un enunciado largo en ejercicios ("Ejercicio 1", "Ejercicio 2"...)
function partirEnunciado(enunciado) {
  const lineas = enunciado.split(/\r?\n/);
  const partes = [];
  let actual = [];
  for (const l of lineas) {
    if (/^\s*(#+\s*|\/\/\s*)?(ejercicio|apartado|parte)\s+\d+/i.test(l) && actual.join("").trim()) { partes.push(actual.join("\n")); actual = []; }
    actual.push(l);
  }
  if (actual.join("").trim()) partes.push(actual.join("\n"));
  return partes.length ? partes : [enunciado];
}

async function cargar(dir) {
  const { getLlama } = await lib();
  if (!llama) llama = await getLlama({ gpu: false });
  if (!modelo) modelo = await llama.loadModel({ modelPath: await rutaModelo(dir) });
}

// una pregunta suelta al modelo
async function preguntar(sistema, pregunta, opciones) {
  const { LlamaChatSession } = await lib();
  const contexto = await modelo.createContext({ contextSize: { max: 8192 } });
  try {
    const sesion = new LlamaChatSession({ contextSequence: contexto.getSequence(), systemPrompt: sistema });
    return await sesion.prompt(pregunta, { temperature: 0.2, ...opciones });
  } finally {
    await contexto.dispose();
  }
}

// saca el codigo de la respuesta (quita los ``` si los pone)
function limpiarCodigo(t) {
  const m = t.match(/```[^\n]*\n([\s\S]*?)(```|$)/);
  if (m) t = m[1];
  return t.replace(/\s+$/, "") + "\n";
}


// arreglos que el modelo pequeno no cumple siempre: se hacen aqui a mano
const quitarTildes = (t) => t.normalize("NFD").replace(/[̀-ͯ]/g, "");
const clave = (l) => l.trim().replace(/'/g, '"').replace(/\s+/g, " ");

function pulirPython(codigo, enunciado, existente) {
  let lineas = codigo.split("\n");
  const enun = clave(enunciado).toLowerCase();
  const pide = (...p) => p.some((x) => enun.includes(x));

  // pandas sin inplace=True
  lineas = lineas.map((l) => {
    let m = l.match(/^(\s*)([\w.]+)\[(["'][^"']+["'])\]\.(\w+)\((.*?),?\s*inplace\s*=\s*True\)\s*$/);
    if (m) return `${m[1]}${m[2]}[${m[3]}] = ${m[2]}[${m[3]}].${m[4]}(${m[5]})`;
    m = l.match(/^(\s*)([\w.]+)\.(\w+)\((.*?),?\s*inplace\s*=\s*True\)\s*$/);
    if (m) return `${m[1]}${m[2]} = ${m[2]}.${m[3]}(${m[4]})`;
    return l;
  });

  // graficas: fuera titulos, etiquetas, tamano y tight_layout si el enunciado no los pide
  if (!pide("titulo", "título", "title")) lineas = lineas.filter((l) => !/(plt\.title|\.set_title|plt\.suptitle)\(/.test(l));
  if (!pide("etiqueta", "label", "eje x", "eje y")) lineas = lineas.filter((l) => !/(plt\.[xy]label|\.set_[xy]label)\(/.test(l));
  if (!pide("tight_layout")) lineas = lineas.filter((l) => !/plt\.tight_layout\(/.test(l));
  if (!pide("figsize", "tamano", "tamaño")) {
    lineas = lineas.filter((l) => !/^\s*plt\.figure\(\s*figsize\s*=.*\)\s*$/.test(l));
    lineas = lineas.map((l) => l.replace(/,\s*figsize\s*=\s*\([^)]*\)/, ""));
  }

  // si hay grafica y falta plt.show, se pone al final
  const todo = lineas.join("\n");
  if (/\b(sns|plt)\.\w+\(/.test(todo) && !/plt\.show\(/.test(todo) && !/plt\.show\(/.test(existente)) {
    while (lineas.length && !lineas[lineas.length - 1].trim()) lineas.pop();
    lineas.push("plt.show()");
    if (!/import matplotlib\.pyplot as plt/.test(todo + existente)) lineas.unshift("import matplotlib.pyplot as plt");
  }

  // imports: arriba del todo, sin repetir y solo los que se usan
  const esImport = (l) => /^(import |from \S+ import )/.test(l);
  const ya = new Set(existente.split("\n").map(clave));
  const resto = lineas.filter((l) => !esImport(l));
  const cuerpo = resto.join("\n") + "\n" + existente;
  const usado = (nombre) => new RegExp("\\b" + nombre.replace(/[.]/g, "\\.") + "\\b").test(cuerpo);
  const imps = [];
  for (const l of lineas.filter(esImport)) {
    if (ya.has(clave(l)) || imps.some((x) => clave(x) === clave(l))) continue;
    let nombres = [];
    let m = l.match(/^import\s+([\w.]+)(\s+as\s+(\w+))?\s*$/);
    if (m) nombres = [m[3] || m[1]];
    m = l.match(/^from\s+\S+\s+import\s+(.+)$/);
    if (m) nombres = m[1].split(",").map((x) => x.trim().split(/\s+as\s+/).pop()).filter((x) => x && x !== "*");
    if (!nombres.length || nombres.some(usado)) imps.push(l);
  }
  lineas = resto;

  // comentarios: solo uno, corto, en minuscula, sin comas, puntos ni tildes
  // (los que ya venian en el enunciado o en el archivo se dejan como estan)
  const limpiar = (c) => quitarTildes(c.toLowerCase()).replace(/^\d+[.)]\s*/, "").replace(/[,.;:¿?¡!()"']/g, "").replace(/\s+/g, " ").trim().split(" ").slice(0, 12).join(" ");
  let puesto = false;
  lineas = lineas.flatMap((l) => {
    const m = l.match(/^(\s*)#\s*(.*)$/);
    if (!m) return [l];
    if (enun.includes(clave(l).toLowerCase()) || ya.has(clave(l))) return [l];
    // el primer comentario propio se queda en su sitio, en su estilo; el resto fuera
    if (!puesto && limpiar(m[2])) { puesto = true; return [m[1] + "# " + limpiar(m[2])]; }
    return [];
  });
  lineas = lineas.map((l) => {
    const m = l.match(/^(.*?\S)\s+#\s*(.*)$/);
    if (!m || /["']/.test(m[2]) || enun.includes(clave(l).toLowerCase())) return l;
    return m[1];
  });
  while (lineas.length && !lineas[0].trim()) lineas.shift();

  // sin lineas en blanco de mas
  const salida = [...imps, ...(imps.length && lineas.length ? [""] : []), ...lineas].join("\n").replace(/\n{3,}/g, "\n\n");
  return salida.replace(/\s+$/, "") + "\n";
}

function pulir(ruta, codigo, enunciado, existente) {
  if (!ruta.endsWith(".py")) return codigo;
  try { return pulirPython(codigo, enunciado, existente || ""); } catch (e) { return codigo; }
}

const normal = (r) => r.replace(/\\/g, "/").replace(/^\.?\//, "");

// resuelve un ejercicio: primero que archivos hacen falta y luego cada archivo como texto normal
// de lo ya escrito solo pasa lo importante: imports, funciones, clases y variables de arriba del todo
function resumir(codigo) {
  return codigo.split("\n").filter((l) => /^(import |from |def |class |[A-Za-z_]\w*\s*=[^=])/.test(l)).map((l) => (l.length > 120 ? l.slice(0, 120) + "..." : l)).join("\n");
}

async function resolverEjercicio(dir, carpeta, archivoActual, ejercicio, reglas, hechos, proyecto) {
  await cargar(dir);
  const actual = normal(path.relative(carpeta, archivoActual));
  // el proyecto se lee una sola vez al principio; lo que va escribiendo no se vuelve a leer entero
  if (proyecto === undefined) proyecto = leerContexto(carpeta, archivoActual);
  const yaHecho = Object.entries(hechos).map(([r, c]) => [r, resumir(c)]).filter(([, c]) => c).map(([r, c]) => "### " + r + "\n" + c).join("\n\n");
  const base = (proyecto ? "CODIGO DEL PROYECTO:\n" + proyecto + "\n\n" : "") + (yaHecho ? "YA ESCRITO ANTES (resumen):\n" + yaHecho + "\n\n" : "") + "ENUNCIADO:\n" + ejercicio;

  // solo pregunta por archivos si el enunciado pide varios
  let rutas = [actual];
  const nombres = ejercicio.match(/[\w\-\/]+\.(py|js|ts|php|java|html|css|txt|json|c|cpp|h)\b/gi) || [];
  if (nombres.length > 1 || /[├└]/.test(ejercicio) || /paquete|modulo|carpeta|estructura/i.test(ejercicio)) {
    const g = await llama.createGrammarForJsonSchema({ type: "object", properties: { archivos: { type: "array", minItems: 1, items: { type: "string" } } }, required: ["archivos"] });
    const res = await preguntar(
      "Eres un programador. Dices que archivos de codigo hay que crear para resolver un enunciado.",
      base + "\n\nEl enunciado esta en el archivo " + actual + ". Responde con la lista de rutas relativas de los archivos de codigo que hay que escribir, en el orden en que conviene escribirlos (primero los que importan otros). Si un archivo de datos de prueba hace falta, incluyelo tambien. Si basta con un archivo, usa " + actual + ".",
      { grammar: g, maxTokens: 400 });
    const lista = g.parse(res).archivos.map(normal).filter((r) => r && !r.startsWith("..") && !path.isAbsolute(r));
    if (lista.length) rutas = [...new Set(lista)];
    // paquetes de python: su __init__.py aunque el modelo lo olvide
    for (const r of [...rutas]) {
      const d = path.posix.dirname(r);
      const ini = d + "/__init__.py";
      if (r.endsWith(".py") && d !== "." && ejercicio.includes("__init__.py") && !rutas.includes(ini)) rutas.unshift(ini);
    }
  }

  const archivos = [];
  for (const ruta of rutas) {
    const otros = archivos.map((a) => "### " + a.ruta + "\n" + a.contenido).join("\n\n");
    const res = await preguntar(
      "Eres un programador que resuelve enunciados usando el codigo que te pasen del proyecto.\n" + reglas,
      base + (otros ? "\n\nARCHIVOS YA ESCRITOS PARA ESTE EJERCICIO:\n" + otros : "") +
        "\n\nArchivos de este ejercicio: " + rutas.join(", ") + ".\nEscribe AHORA solo el codigo del archivo " + ruta + " para este ejercicio (no repitas lo que ya hay escrito en ese archivo). Responde solo con el codigo dentro de un bloque ```.",
      { maxTokens: 2500 });
    let existente = "";
    try { existente = fs.readFileSync(path.join(carpeta, ruta), "utf8"); } catch (e) {}
    if (hechos[ruta]) existente += "\n" + hechos[ruta];
    let codigo = pulir(ruta, limpiarCodigo(res), ejercicio, existente);
    if (ruta.endsWith("__init__.py") && !/\S/.test(codigo.replace(/^#.*$/gm, ""))) codigo = "";
    archivos.push({ ruta, contenido: codigo });
  }
  return archivos;
}

// suelta la memoria cuando termina
async function liberar() {
  if (modelo) { await modelo.dispose(); modelo = null; }
}

module.exports = { pulir, rutaModelo, modeloDescargado, leerContexto, partirEnunciado, resolverEjercicio, liberar };
