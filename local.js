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

// parte el codigo en bloques de primer nivel (def/for/if con su cuerpo); las lineas en blanco dentro de un cuerpo van con el
function bloquesDe(lineas) {
  const bloques = [];
  let abiertos = 0;
  for (let i = 0; i < lineas.length; i++) {
    const l = lineas[i];
    const sinTexto = l.replace(/(["'])(?:\\.|(?!\1).)*\1/g, "").replace(/#.*$/, "");
    const antes = abiertos;
    abiertos = Math.max(0, abiertos + (sinTexto.match(/[([{]/g) || []).length - (sinTexto.match(/[)\]}]/g) || []).length);
    if (antes > 0 && bloques.length) { bloques[bloques.length - 1].push(l); continue; }
    let dentro = /^\s+\S/.test(l);
    if (!l.trim()) { let j = i + 1; while (j < lineas.length && !lineas[j].trim()) j++; dentro = j < lineas.length && /^\s+\S/.test(lineas[j]); }
    if (bloques.length && dentro) bloques[bloques.length - 1].push(l);
    else bloques.push([l]);
  }
  return bloques;
}

// una asignacion de datos fijos (lista, array, diccionario, numero, texto): repetirla sobra; si calcula algo, no
function esDatoFijo(t) {
  const m = t.match(/^\w+\s*=\s*([\s\S]*)$/);
  if (!m) return false;
  const v = m[1].trim();
  if (/^(np\.array|pd\.DataFrame|pd\.Series)\(\s*[\[{]/.test(v)) return true;
  return /^[\[{"'\d-]/.test(v) && !/\b\w+\s*\(/.test(v.replace(/^(np\.array|pd\.DataFrame)\(/, ""));
}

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

  // si el enunciado no pide ninguna grafica concreta, fuera todas (decir "para un grafico" de contexto no cuenta)
  const pideGrafica = /boxplot|scatter|heatmap|histogram|barplot|countplot|lineplot|pairplot|violinplot|kdeplot|subplots|dashboard|tarta|sns\.|plt\.|visualiz|dibuj|graf[ií]ca\b|haz un gr[aá]fico|crea un gr[aá]fico|gr[aá]fico de (barras|lineas|líneas|dispersion|dispersión|tarta|sectores)/i.test(enunciado);
  if (!pideGrafica && !/\b(sns|plt)\.\w+\(/.test(existente)) {
    const quedan = [];
    let abiertos = 0;
    for (const l of lineas) {
      if (abiertos > 0 || /^\s*(sns|plt|fig|axes|ax)\b[\w.,\s\[\]]*[.=(]/.test(l) && /\b(sns|plt|fig|axes|ax)\b/.test(l) && !/^\s*\w+\s*=\s*(?!.*\b(plt|sns)\.)/.test(l)) {
        abiertos += (l.match(/[([{]/g) || []).length - (l.match(/[)\]}]/g) || []).length;
        if (abiertos < 0) abiertos = 0;
        continue;
      }
      quedan.push(l);
    }
    lineas = quedan.filter((l) => !/^\s*import (seaborn|matplotlib\.pyplot)\b/.test(l));
  }

  // graficas: fuera titulos, etiquetas, tamano y tight_layout si el enunciado no los pide
  if (!pide("titulo", "título", "title")) lineas = lineas.filter((l) => !/(plt\.title|\.set_title|plt\.suptitle)\(/.test(l));
  if (!pide("etiqueta", "label", "nombre de los ejes", "titulo de los ejes", "título de los ejes")) lineas = lineas.filter((l) => !/(plt\.[xy]label|\.set_[xy]label)\(/.test(l));
  if (!pide("tight_layout")) lineas = lineas.filter((l) => !/plt\.tight_layout\(/.test(l));
  if (!pide("figsize", "tamano", "tamaño")) {
    lineas = lineas.filter((l) => !/^\s*plt\.figure\(\s*figsize\s*=.*\)\s*$/.test(l));
    lineas = lineas.map((l) => l.replace(/,\s*figsize\s*=\s*\([^)]*\)/, ""));
  }

  // codigo repetido: si el modelo escribe dos veces el mismo bloque (bucle, if, def) o la misma asignacion, se queda el primero
  {
    const bloques = bloquesDe(lineas);
    const vistos = new Set(bloquesDe(existente.split("\n")).map((b) => b.map((l) => l.trimEnd()).join("\n").trim()).filter((t) => t && !/^(#|print\(|plt\.show)/.test(t)));
    const fuera = new Set();
    bloques.forEach((b, i) => {
      const cab = b[0];
      const texto = b.map((l) => l.trimEnd()).join("\n").trim();
      if (!texto) return;
      const asig = cab.match(/^(\w+)\s*=(?!=)(.*)$/);
      const repetible = (b.length > 1 && !asig) || (asig && esDatoFijo(texto));
      if (repetible && vistos.has(texto)) {
        fuera.add(i);
        // un print de titulo justo encima del bloque repetido tambien sobra
        for (let j = i - 1; j >= 0; j--) {
          const t = bloques[j].join("").trim();
          if (!t) continue;
          if (bloques[j].length === 1 && /^print\((f?["'][^"']*["'])?\)$/.test(t)) fuera.add(j);
          break;
        }
      }
      vistos.add(texto);
    });
    lineas = bloques.filter((b, i) => !fuera.has(i)).flat();
  }

  // la curva kde encima del histograma solo si el enunciado la pide
  if (!pide("kde", "densidad")) lineas = lineas.map((l) => l.replace(/,\s*kde\s*=\s*True/, "").replace(/kde\s*=\s*True\s*,\s*/, ""));

  // un array de enteros copiado y luego dividido con /= rompe en numpy: la copia se hace en decimales
  for (let i = 0; i < lineas.length; i++) {
    const m = lineas[i].match(/^(\s*)(\w+)\s*=\s*(\w+)\.copy\(\)\s*$/);
    if (m && lineas.some((l) => new RegExp("^\\s*" + m[2] + "\\b.*\\/=").test(l))) lineas[i] = m[1] + m[2] + " = " + m[3] + ".astype(float)";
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

// nombres en espanol que el modelo usa en vez de inventarlos en ingles (va al final del mensaje para que pese mas)
const VOCABULARIO = "IMPORTANT: every new variable you create MUST have a Spanish name, never English. Use names like these: " +
  "matriz_correlacion, valores_nulos, tabla_dinamica, total, suma_total, media, media_por_grupo, promedio, resultado, filtrado, datos_filtrados, " +
  "agrupado, conteo, cantidad, lista, lista_ordenada, maximo, minimo, precio, precios, ventas, fila, columna, fecha, dia_semana, " +
  "union, tabla, porcentaje, desviacion, diferencia, nuevo_valor, encontrado, contador, indice, elemento, mayores, menores, " +
  "unidos, sin_duplicados, ordenado, primeros, ultimos. Keep exactly the names already given in the exercise. Do not add anything the exercise does not ask for.";

// funciones de python definidas en un codigo: nombre -> "nombre(parametros)"
function funcionesDe(codigo) {
  const r = {};
  for (const m of codigo.matchAll(/^def\s+(\w+)\s*\(([^)]*)\)/gm)) r[m[1]] = m[1] + "(" + m[2].trim() + ")";
  return r;
}

// a que archivo manda el enunciado cada funcion ("en calculos.py ... funcion valor_total(...)")
function duenosEnunciado(enunciado) {
  const r = {};
  for (const l of enunciado.split(/\r?\n/)) {
    const a = l.match(/([\w\-\/]+\.py)\b/);
    if (!a) continue;
    for (const m of l.matchAll(/\b(\w+)\s*\(/g)) if (!r[m[1]]) r[m[1]] = normal(a[1]);
  }
  return r;
}

// indice para el modelo: que funciones y variables hay ya y en que archivo
function indiceHecho(hechos) {
  const lineas = [];
  for (const [ruta, c] of Object.entries(hechos)) {
    if (!ruta.endsWith(".py")) continue;
    const mod = ruta.replace(/\.py$/, "").replace(/\//g, ".");
    for (const f of Object.values(funcionesDe(c))) lineas.push("- funcion " + f + " en " + ruta + " (se importa: from " + mod + " import " + f.split("(")[0] + ")");
    for (const m of c.matchAll(/^([a-z_]\w*)\s*=[^=]/gm)) lineas.push("- variable " + m[1] + " en " + ruta);
  }
  return [...new Set(lineas)].join("\n");
}

// arreglos entre archivos: funciones repetidas, imports al archivo equivocado y variables que pisan funciones
function arreglarEntreArchivos(ruta, codigo, existente, definidas, duenos, otrosArchivos, enunciado) {
  if (!ruta.endsWith(".py")) return codigo;
  const yaAqui = funcionesDe(existente);
  // bloques de primer nivel
  const bloques = bloquesDe(codigo.split("\n"));
  // variables de arriba que ya estaban en el archivo con el mismo valor: no se vuelven a escribir
  const textoBloque = (b) => b.map((l) => l.trimEnd()).join("\n").trim();
  const yaBloques = new Set([existente, ...Object.values(otrosArchivos || {})].flatMap((c) => bloquesDe(c.split("\n")).map(textoBloque)).filter((t) => esDatoFijo(t)));
  // lo que el enunciado pide en este archivo: si solo son funciones, el codigo suelto de arriba sobra
  const nombreArchivo = ruta.split("/").pop();
  const pedido = (enunciado || "").split(/\r?\n/).filter((l) => l.includes(nombreArchivo)).join(" ");
  const soloFunciones = !/(^|\/)main\.py$/.test(ruta) && /funci[oó]n/i.test(pedido) && !/(crea|define)[^.]*(lista|array|variable|diccionario|dataframe)\b/i.test(pedido);
  const vistas = new Set();
  const quedan = bloques.filter((b) => {
    const t = textoBloque(b);
    if (yaBloques.has(t)) return false;
    if (soloFunciones && t && !/^(def |class |import |from |@|#)/.test(t)) return false;
    const m = b[0].match(/^def\s+(\w+)\s*\(/);
    if (!m) return true;
    const n = m[1];
    if (yaAqui[n] || vistas.has(n)) return false;
    // si el enunciado la pone en otro archivo, aqui sobra
    if (duenos[n] && duenos[n] !== ruta) return false;
    if (!duenos[n] && definidas[n] && definidas[n] !== ruta) return false;
    vistas.add(n);
    return true;
  });
  let lineas = quedan.flat();
  // imports desde el archivo donde de verdad esta cada funcion
  const modDe = (n) => { const r = duenos[n] || definidas[n]; return r ? r.replace(/\.py$/, "").replace(/\//g, ".") : null; };
  lineas = lineas.flatMap((l) => {
    const m = l.match(/^from\s+([\w.]+)\s+import\s+(.+)$/);
    if (!m || m[2].includes("(")) return [l];
    const grupos = {};
    for (const n of m[2].split(",").map((x) => x.trim()).filter(Boolean)) {
      const nombre = n.split(/\s+as\s+/)[0];
      const mod = (definidas[nombre] || duenos[nombre]) ? modDe(nombre) : m[1];
      (grupos[mod] = grupos[mod] || []).push(n);
    }
    return Object.entries(grupos).map(([mod, ns]) => "from " + mod + " import " + ns.join(", "));
  });
  const propio = ruta.replace(/\.py$/, "").replace(/\//g, ".");
  lineas = lineas.filter((l) => !new RegExp("^from\\s+" + propio.replace(/[.]/g, "\\.") + "\\s+import\\b").test(l));
  const todoTexto = lineas.join("\n") + "\n" + existente;
  for (const [alias, imp] of [["sns", "import seaborn as sns"], ["plt", "import matplotlib.pyplot as plt"], ["np", "import numpy as np"], ["pd", "import pandas as pd"]]) {
    if (new RegExp("\\b" + alias + "\\.\\w").test(lineas.join("\n")) && !todoTexto.includes(imp)) lineas.unshift(imp);
  }
  const impVistos = new Set(existente.split("\n").filter((l) => /^(import|from)\s/.test(l)).map((l) => l.trim()));
  lineas = lineas.filter((l) => { if (!/^(import|from)\s/.test(l)) return true; if (impVistos.has(l.trim())) return false; impVistos.add(l.trim()); return true; });
  // funciones de otros archivos que se usan sin importarlas: se importan
  const cuerpo = lineas.join("\n");
  const faltan = {};
  for (const [n, r] of Object.entries(definidas)) {
    if (r === ruta || !new RegExp("\\b" + n + "\\s*\\(").test(cuerpo)) continue;
    if (new RegExp("^def\\s+" + n + "\\b", "m").test(cuerpo + "\n" + existente)) continue;
    if (new RegExp("^from\\s+\\S+\\s+import\\s+.*\\b" + n + "\\b", "m").test(cuerpo + "\n" + existente)) continue;
    const mod = (duenos[n] || r).replace(/\.py$/, "").replace(/\//g, ".");
    (faltan[mod] = faltan[mod] || []).push(n);
  }
  // variables de arriba de otros archivos que se usan aqui sin definirlas ni importarlas: se importan de su archivo
  for (const [r, c] of Object.entries(otrosArchivos || {})) {
    if (!r.endsWith(".py") || /(^|\/)main\.py$/.test(r)) continue;
    const mod = r.replace(/\.py$/, "").replace(/\//g, ".");
    for (const m of c.matchAll(/^([a-z_]\w*)\s*=[^=]/gm)) {
      const n = m[1];
      if (!new RegExp("\\b" + n + "\\b").test(cuerpo)) continue;
      if (new RegExp("^" + n + "\\s*=[^=]", "m").test(cuerpo + "\n" + existente)) continue;
      if (new RegExp("^from\\s+\\S+\\s+import\\s+.*\\b" + n + "\\b", "m").test(cuerpo + "\n" + existente)) continue;
      if (!(faltan[mod] || []).includes(n)) (faltan[mod] = faltan[mod] || []).push(n);
    }
  }
  for (const [mod, ns] of Object.entries(faltan)) lineas.unshift("from " + mod + " import " + ns.join(", "));
  // una variable que se llama igual que una funcion la pisa: se renombra
  const funciones = new Set([...Object.keys(definidas), ...Object.keys(funcionesDe(lineas.join("\n")))]);
  for (let i = 0; i < lineas.length; i++) {
    const m = lineas[i].match(/^(\s*)(\w+)\s*=\s*(\w+)\(/);
    if (!m || m[2] !== m[3] || !funciones.has(m[2])) continue;
    const viejo = m[2], nuevo = "lista_" + viejo;
    lineas[i] = lineas[i].replace(new RegExp("^(\\s*)" + viejo), "$1" + nuevo);
    for (let j = i + 1; j < lineas.length; j++) lineas[j] = lineas[j].replace(new RegExp("\\b" + viejo + "\\b(?!\\s*\\()", "g"), nuevo);
  }
  // comentario que solo es el nombre del archivo (# mainpy)
  const solo = ruta.split("/").pop().replace(/\W/g, "").toLowerCase();
  lineas = lineas.filter((l) => { const m = l.match(/^\s*#\s*(.*)$/); return !m || m[1].replace(/\W/g, "").toLowerCase() !== solo; });
  while (lineas.length && !lineas[0].trim()) lineas.shift();
  return lineas.join("\n");
}

async function resolverEjercicio(dir, carpeta, archivoActual, ejercicio, reglas, hechos, proyecto) {
  await cargar(dir);
  const actual = normal(path.relative(carpeta, archivoActual));
  // el proyecto se lee una sola vez al principio; lo que va escribiendo no se vuelve a leer entero
  if (proyecto === undefined) proyecto = leerContexto(carpeta, archivoActual);
  // lo ya escrito: entero si es poco, si no solo lo importante
  const largo = Object.values(hechos).join("").length;
  const yaHecho = Object.entries(hechos).map(([r, c]) => [r, largo < 6000 ? c.trim() : resumir(c)]).filter(([, c]) => c).map(([r, c]) => "### " + r + "\n" + c).join("\n\n");
  const indice = indiceHecho(hechos);
  const base = (proyecto ? "CODIGO DEL PROYECTO:\n" + proyecto + "\n\n" : "") +
    (yaHecho ? "YA ESCRITO EN EJERCICIOS ANTERIORES:\n" + yaHecho + "\n\n" : "") +
    (indice ? "YA EXISTE (no lo vuelvas a escribir; usalo importandolo de su archivo y llamalo con sus parametros):\n" + indice + "\n\n" : "") +
    "ENUNCIADO:\n" + ejercicio;

  // solo pregunta por archivos si el enunciado pide varios
  let rutas = [actual];
  const nombres = ejercicio.match(/[\w\-\/]+\.(py|js|ts|php|java|html|css|txt|json|c|cpp|h)\b/gi) || [];
  const hechosCodigo = Object.keys(hechos).filter((r) => !/\.(txt|md)$/i.test(r));
  const nombrados = [...new Set(nombres.map(normal).filter((r) => r !== actual && !/\.(txt|md|json)$/i.test(r)))];
  if ((nombrados.length > 1 || (nombrados.length === 1 && hechosCodigo.length)) && !/[├└]/.test(ejercicio) && !/paquete|carpeta|estructura/i.test(ejercicio)) {
    const ultimoMain = nombrados.filter((r) => /(^|\/)main\.py$/.test(r));
    rutas = [...nombrados.filter((r) => !ultimoMain.includes(r)), ...ultimoMain];
  } else
  if (nombres.length > 1 || hechosCodigo.length > 1 || /[├└]/.test(ejercicio) || /paquete|modulo|carpeta|estructura/i.test(ejercicio)) {
    const g = await llama.createGrammarForJsonSchema({ type: "object", properties: { archivos: { type: "array", minItems: 1, items: { type: "string" } } }, required: ["archivos"] });
    const res = await preguntar(
      "Eres un programador. Dices que archivos de codigo hay que crear para resolver un enunciado.",
      base + "\n\nEl enunciado esta en el archivo " + actual + ". Responde con la lista de rutas relativas de los archivos de codigo que hay que escribir, en el orden en que conviene escribirlos (primero los que importan otros). Si un archivo de datos de prueba hace falta, incluyelo tambien. Si basta con un archivo, usa " + actual + ".",
      { grammar: g, maxTokens: 400 });
    const lista = g.parse(res).archivos.map(normal).filter((r) => r && !r.startsWith("..") && !path.isAbsolute(r));
    // el archivo del enunciado y los de texto no se tocan (salvo que el enunciado pida crear ese .txt)
    const valida = (r) => r !== actual && (!/\.(txt|md)$/i.test(r) || new RegExp("crea[^\\n]*" + r.replace(/[.]/g, "\\."), "i").test(ejercicio));
    const buenas = lista.filter(valida);
    if (buenas.length) rutas = [...new Set(buenas)];
    else if (hechosCodigo.length) rutas = hechosCodigo;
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
        "\n\nArchivos de este ejercicio: " + rutas.join(", ") + ".\nEscribe AHORA solo el codigo del archivo " + ruta + " para este ejercicio (no repitas lo que ya hay escrito en ese archivo). Responde solo con el codigo dentro de un bloque ```.\n\n" + VOCABULARIO,
      { maxTokens: 2500 });
    let existente = "";
    try { existente = fs.readFileSync(path.join(carpeta, ruta), "utf8"); } catch (e) {}
    if (hechos[ruta]) existente += "\n" + hechos[ruta];
    let codigo = pulir(ruta, limpiarCodigo(res), ejercicio, existente);
    const definidas = {};
    for (const [r, c] of [...Object.entries(hechos), ...archivos.map((a) => [a.ruta, a.contenido])]) for (const n of Object.keys(funcionesDe(c))) if (!definidas[n]) definidas[n] = r;
    const otrosArchivos = {};
    for (const [r, c] of [...Object.entries(hechos), ...archivos.map((a) => [a.ruta, a.contenido])]) if (r !== ruta) otrosArchivos[r] = (otrosArchivos[r] || "") + "\n" + c;
    codigo = arreglarEntreArchivos(ruta, codigo, existente, definidas, duenosEnunciado(ejercicio), otrosArchivos, ejercicio);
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
