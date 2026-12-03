const vscode = require("vscode");
const fs = require("fs");
const path = require("path");

let pausado = false;
let escribiendo = false;
let velocidad = 0.9;
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

async function dormir(ms) {
  if (reanudando) return;
  await espera(ms / velocidad);
  while (pausado) await espera(100);
}

// marca las letras de dentro de strings de formato ("%Y-%m-%d", f"{x}") para ir despacio
function marcarLentas(texto) {
  const lentas = new Array(texto.length).fill(false);
  const re = /(["'])((?:\\.|(?!\1).)*)\1/g;
  let m;
  while ((m = re.exec(texto))) {
    if (/%[A-Za-z]|[{}\[\]]/.test(m[2])) {
      for (let k = m.index + 1; k < m.index + m[0].length - 1; k++) lentas[k] = true;
    }
  }
  return lentas;
}

// ---- forma de escribir de Iker (perfil del escritor: test.py + suavizar con fluidez 0.75) ----
const PERFIL = {
  ms: { letra: 119, inicio: 178, mayus: 166, digito: 153, simbolo: 260, espacio: 187 },
  sigma: 0.336,
  inicio_linea: [219, 626], pensar: [433, 1164],
  respirar: { cada: 45, ms: [712, 1307] },
  fallos: 0.03, palabra: 0.111,
  borrados: [0.458, 0.236, 0.069, 0.167, 0.069],
  reaccion: [338, 713], tras_borrar: [104, 375],
};
const PENSAR = /^\s*(def |class |function |async |const |let |var |if |for |while |return|import |from |try|except|catch|else|elif|switch|export )/;
// palabras que se escriben de memoria: muy rapido
const COMUNES = new Set(("const let var function return this if else for while of in new class async await " +
  "true false null undefined console log error warn import from export default try catch throw typeof " +
  "def self print None True False and or not elif except with as pass lambda yield len range str int " +
  "list dict set get map filter push length string number value id the de la el que en").split(" "));
// teclas vecinas (QWERTY espanol) para los fallos de dedo
const FILAS = ["1234567890", "qwertyuiop", "asdfghjklñ", "zxcvbnm,.-"];
const VECINAS = {};
FILAS.forEach((fila, f) => [...fila].forEach((c, i) => {
  VECINAS[c] = [fila[i - 1], fila[i + 1], (FILAS[f - 1] || "")[i], (FILAS[f + 1] || "")[i]].filter((x) => x && /[a-zñ]/.test(x));
}));

// ---- medido en los tests de Iker (analizar_libre.py del escritor, 3044 teclas) ----
// velocidad de cada palabra frente a su media (0.8 = un 20% mas rapida), suavizado al 70%
const PALABRAS = {"self":0.99,"import":0.94,"date":0.9,"vence":0.77,"not":0.89,"if":1.16,"json":0.89,"def":0.82,"tareas":0.98,"from":0.76,"None":1.34,"ruta":0.85,"for":1.07,"pendientes":0.91,"class":0.88,"list":0.73,"bool":1.1,"return":0.96,"and":0.99,"hecha":0.8,"else":0.92,"in":0.91,"len":0.96,"dataclass":1.07,"Path":1.21,"prioridad":1.03,"str":1.43,"field":1.07,"marca":0.8,"extra":1.03,"datos":1.04,"nombre":1.03,"precio":0.88,"this":0.92,"stock":1.16,"cantidad":0.88,"de":0.6,"re":0.66,"pathlib":1.23,"home":0.84,"baja":0.87,"titulo":1.25,"etiquetas":0.94,"media":1.03,"False":0.94,"atrasada":1.13,"today":1.08,"is":0.91,"cargar":0.98,"resumen":1.14,"por_prioridad":0.96,"print":0.85,"Tarea":0.98,"loads":1.05,"get":1.29,"const":0.86};
// ms medidos entre cada par de letras (los dedos van mas rapido en unos pares que en otros)
const BIGRAMAS = {"en":105,"da":105,"or":116,"as":83,"re":72,"ta":97,"at":142,"el":126,"se":75,"ar":150,"st":120,"on":97,"ad":90,"no":127,"to":132,"es":165,"ce":67,"te":75,"de":83,"tr":68,"ri":116,"lf":154,"rt":178,"ve":90,"nd":136,"po":68,"pr":130,"ne":108,"nt":105,"ro":100,"nc":108,"ea":150,"me":112,"im":74,"om":90,"ti":149,"is":97,"di":105,"ie":102,"ch":74,"et":187,"in":90,"ra":176,"mp":166,"so":82,"la":97,"ec":124,"io":82,"id":112,"ca":93,"cl":120,"an":98,"ss":169,"th":158,"li":188,"rc":210,"tu":135,"ot":123,"co":94,"ac":180,"hi":83,"ef":106,"lo":150,"he":78,"ha":139,"ma":79,"if":131,"lt":142,"pe":134,"js":123,"fr":164,"ed":180,"it":120,"ul":216,"fa":82,"ct":255,"od":255,"ut":83,"fo":126,"ue":68,"ol":165,"ls":109,"sa":162,"ns":105,"ru":132,"os":162,"uc":94,"fi":209,"pa":300,"iv":134,"vo":135,"al":142,"bo":105,"ur":90,"rn":98,"er":135,"du":165,"br":82,"ci":96,"su":128,"um":198,"ld":256,"aj":94,"sr":352,"oo":465,"ex":398,"xt":342,"le":128,"rr":166,"mb":187,"oc":176,"ge":105,"ni":113,"ll":127,"iq":83,"qu":119,"ia":105,"ay":210,"oi":315,"nu":127,"ng":120,"cu":180,"ck":98,"ew":90};
// como va cada cosa: palabras de comentario mas rapidas que el codigo, nombres nuevos algo mas lentos
const RITMO = { comentario: 0.9, texto: 0.9, nuevo: 1.03, segunda: 0.97, memoria: 0.78 };
// nombres largos a trozos: pausa en mitad de la palabra (5-8 letras 37%, 9+ 70%; suavizado)
const TROZOS = { medio: 0.25, largo: 0.5, ms: [400, 950] };
// pausas para pensar en mitad de la linea: [probabilidad, ms] segun lo que viene
// (medido copiando, asi que las probabilidades van a la mitad: al copiar se mira mucho la referencia)
const CONTEXTO = {
  "antes(": [0.3, [900, 1800]], "antes[": [0.25, [900, 1500]], "antes.": [0.22, [800, 1500]],
  "antes:": [0.2, [900, 1500]], "antes{": [0.2, [900, 1500]], "antes\"": [0.2, [750, 1200]],
  "antes,": [0.15, [900, 1200]], "antes=": [0.14, [900, 1400]], "antescierre": [0.1, [800, 1500]],
  "tras=": [0.22, [800, 1600]], "tras(": [0.2, [800, 1600]], "tras:": [0.12, [800, 1300]],
  nuevo: [0.12, [760, 1500]], escrito: [0.12, [850, 1500]], clave: [0.07, [800, 1200]],
  palabra: [0.05, [770, 1270]], comentario: [0.1, [600, 1600]], comentarioComa: [0.3, [700, 1600]],
};
// fallos de simbolo (8 por cada 100 simbolos medidos; aqui la mitad): Shift soltado antes de tiempo,
// AltGr con la tecla de al lado, o la tecla vecina de la fila de numeros
const FALLO_SIMBOLO = 0.04;
// errores que se descubren tarde (entre los dos, mas o menos uno cada 15-20 lineas):
// olvidar los ":" de un def/if/for (se ve al pulsar enter) y escribir mal un nombre al definirlo
// (se arregla al volver a escribirlo bien mas abajo)
const OLVIDO_DOS_PUNTOS = 0.12;
// nombres mal escritos: no todas las variables, solo unas pocas por archivo
// (2-4 variables: 1 · 5-7: 2 · 8-10: 3 ... ; con una sola variable, ninguna)
const RE_DEFINE = /^(\s*)([A-Za-z_][A-Za-z0-9_]{4,})(\s*=(?!=))/;
function sitiosErrata(nombre) {
  const r = [];
  for (let j = 1; j < nombre.length - 2; j++) if (/[a-z]/.test(nombre[j]) && /[a-z]/.test(nombre[j + 1]) && nombre[j] !== nombre[j + 1]) r.push(j);
  return r;
}
function elegirErratas(lineas) {
  const vistos = new Set(), candidatas = [];
  lineas.forEach((l, i) => {
    const m = l.match(RE_DEFINE);
    if (!m || vistos.has(m[2])) return;
    vistos.add(m[2]);
    if (!COMUNES.has(m[2]) && sitiosErrata(m[2]).length) candidatas.push(i);
  });
  const n = candidatas.length;
  const cuantas = n < 2 ? 0 : Math.max(1, Math.floor((n + 1) / 3));
  for (let j = n - 1; j > 0; j--) { const x = Math.floor(Math.random() * (j + 1)); [candidatas[j], candidatas[x]] = [candidatas[x], candidatas[j]]; }
  return new Set(candidatas.slice(0, cuantas));
}
const SIMBOLO_MAL = {
  "(": ["8", ")", "/"], ")": ["9", "(", "="], "=": ["0", ")"], "\"": ["2", "·"], ":": [".", ";"], ";": [",", ":"],
  "_": ["-"], "?": ["'"], "/": ["7", "("], ">": ["<"], "*": ["+"], "!": ["1"], "[": ["{"], "]": ["}"],
  "{": ["["], "}": ["]"], "#": ["@"], "@": ["#"], "|": ["\\"], ",": [";", "."], ".": [":", "-"], "-": ["."], "'": ["¡"],
};
const CLAVES = new Set("def class return if elif else for while in not and or is import from with as try except finally raise lambda yield pass const let var function new this async await import export of typeof".split(" "));

// parejas que vs code cierra solo al abrir: ( [ { y comillas, si se cierran en la misma linea
function parejas(texto) {
  const r = new Map();
  const pila = [];
  const cierra = { "(": ")", "[": "]", "{": "}" };
  for (let k = 0; k < texto.length; k++) {
    const c = texto[k];
    if (c === "#") break;
    if (c === "'" || c === '"') {
      let j = k + 1;
      while (j < texto.length && texto[j] !== c) j += texto[j] === "\\" ? 2 : 1;
      if (j < texto.length) { r.set(k, j); k = j; continue; }
      break;
    }
    if (cierra[c]) pila.push(k);
    else if (/[)\]}]/.test(c) && pila.length && cierra[texto[pila[pila.length - 1]]] === c) r.set(pila.pop(), k);
  }
  return r;
}

// cuanto cuesta pensar una linea: mas parentesis, puntos, argumentos y largo = mas rato
function dificultad(texto) {
  const t = texto.trim();
  if (t.length < 14 && !/[([{]/.test(t)) return 0;
  let d = t.length / 28;
  d += (t.match(/\(/g) || []).length * 0.5 + (t.match(/\[/g) || []).length * 0.4 + (t.match(/\.\w/g) || []).length * 0.35;
  d += (t.match(/\w+\s*=(?!=)/g) || []).length * 0.3 + (t.match(/lambda|\bfor\b.*\bin\b|%|\{.*\}/g) || []).length * 0.6;
  if (PENSAR.test(texto)) d += 0.8;
  return Math.min(d, 4.5);
}

// tempo: paseo suave alrededor de 1 (una persona cambia de ritmo a rachas, no tecla a tecla)
let tempo = 1;
function pulso() {
  const u = 1 - Math.random(), v = Math.random();
  const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  tempo += (1 - tempo) * 0.04 + z * 0.025;
  tempo = Math.max(0.8, Math.min(1.25, tempo));
  return tempo;
}
const entre = (par) => azar(par[0], par[1]);
// posicion de la palabra en la lista de sugerencias (-1 si no esta)
// si vs code muestra otras palabras que encajan saltandose letras (como buffering con en) devuelve -2
async function indiceSugerencia(uri, pos, prefijo, palabra) {
  try {
    const lista = await vscode.commands.executeCommand("vscode.executeCompletionItemProvider", uri, pos);
    if (!lista || !lista.items) return -1;
    const nombre = (it) => (typeof it.label === "string" ? it.label : it.label.label);
    const p = prefijo.toLowerCase();
    const salteada = (t) => { let j = 0; for (const ch of t.toLowerCase()) if (ch === p[j]) j++; return j === p.length; };
    const todos = lista.items.map(nombre);
    if (!todos.includes(palabra)) return -1;
    if (todos.some((t) => !t.toLowerCase().startsWith(p) && salteada(t))) return -2;
    const items = lista.items
      .filter((it) => nombre(it).toLowerCase().startsWith(p))
      .sort((a, b) => (a.sortText || nombre(a)).localeCompare(b.sortText || nombre(b)));
    const idx = items.findIndex((it) => nombre(it) === palabra);
    if (idx < 0 || idx > 8) return -1;
    return idx;
  } catch (e) {
    return -1;
  }
}
const azar = (a, b) => a + Math.random() * (b - a);

// log-normal: la mayoria cerca de la media, de vez en cuando una tecla bastante mas lenta
function lognormal(media, sigma) {
  const u = 1 - Math.random(), v = Math.random();
  const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  return media * Math.exp(sigma * z - sigma * sigma / 2);
}

// espera antes de la tecla `sig` (la siguiente), como en el escritor
// rapida < 1 mientras escribe una palabra de memoria (comun o ya escrita 2 veces)
function retardoLetra(sig, anterior, lenta, rapida = 1) {
  let k;
  if (sig === " ") k = "espacio";
  else if (/[0-9]/.test(sig)) k = "digito";
  else if (/[A-ZÁÉÍÓÚÑ]/.test(sig)) k = "mayus";
  else if (/[a-zñáéíóú_]/i.test(sig)) k = /\w/.test(anterior || "") ? "letra" : "inicio";
  else k = "simbolo";
  const f = k === "espacio" || k === "simbolo" ? 1 : rapida;
  let media = PERFIL.ms[k];
  // dentro de palabra: cada par de letras a su ritmo (mitad medido, mitad media para que no de tirones)
  if (k === "letra") {
    const b = BIGRAMAS[((anterior || "") + sig).toLowerCase()];
    if (b) media = 0.5 * media + 0.5 * Math.max(60, Math.min(260, b));
  }
  let t = lognormal(media, PERFIL.sigma) * pulso() * f;
  // teclado espanol: los simbolos con mayus tardan mas y los de altgr mas todavia
  if (k === "simbolo") {
    if (/[\\|@#~€¬\[\]{}]/.test(sig)) t *= 1.7;
    else if (/[!"·$%&/()=?¿ª^*¨;:>]/.test(sig)) t *= 1.35;
  }
  // despues de un simbolo cuesta un poco volver a las letras
  if (anterior && /[^\w\sñáéíóú]/i.test(anterior) && k !== "simbolo") t *= 1.25;
  // strings de formato ("%Y-%m-%d", f"{x}"): mirar bien lo que se escribe
  if (lenta && sig !== "\"" && sig !== "'") t += lognormal(170, 0.35);
  return t;
}

// estado: lineas finales y lo que hay visible de cada una
// guardado del progreso para poder seguir si se corta
let almacen = null;
let reanudando = false;
const rutaEstado = () => path.join(almacen || require("os").tmpdir(), "dracula-estado.json");
function leerEstados() { try { return JSON.parse(fs.readFileSync(rutaEstado(), "utf8")); } catch (e) { return {}; } }
function guardarEstados(e) { try { fs.writeFileSync(rutaEstado(), JSON.stringify(e)); } catch (er) {} }
function hayEstado(ruta) { return !!leerEstados()[ruta]; }

class Documento {
  constructor(doc, lineas, existentes) {
    this.doc = doc;
    this.clave = doc.uri.fsPath;
    this.lineas = lineas;
    this.visible = lineas.map(() => false);
    this.contenido = lineas.map(() => "");
    this.colas = lineas.map(() => "");
    this.mirados = new Set();
    this.base = doc.getText().length;
    this.vistas = new Map();   // palabras ya escritas (la 3a vez ya sale de memoria)
    this.desdePausa = 0;
    this.arreglar = null;      // fallo a medio borrar { i, len } por si se corta
    this.erratas = [];         // nombres escritos mal que aun no ha visto { i, col, malo, bueno }
    this.marcadas = elegirErratas(lineas);   // lineas donde va a escribir mal el nombre
    this.olvido = null;        // cabecera a la que le faltan los ":" { i }
    // codigo que ya estaba en el archivo: se queda tal cual y solo se escribe lo nuevo
    if (existentes && !leerEstados()[this.clave]) {
      this.visible = existentes.slice();
      this.contenido = lineas.map((l, k) => (existentes[k] ? l : ""));
      this.base = 0;
      this.guardar();
    }
    // si se quedo a medias y el archivo sigue igual, sigue desde ahi
    const e = leerEstados()[this.clave];
    if (e && e.codigo === lineas.join("\n")) {
      let texto = doc.getText().slice(0, e.base);
      e.visible.forEach((v, k) => { if (v) texto += e.contenido[k] + ((e.colas || [])[k] || "") + "\n"; });
      if (texto === doc.getText()) {
        this.visible = e.visible;
        this.contenido = e.contenido;
        this.colas = e.colas || lineas.map(() => "");
        this.base = e.base;
        this.arreglar = e.arreglar || null;
        this.erratas = e.erratas || [];
        this.marcadas = new Set(e.marcadas || []);
        this.olvido = e.olvido || null;
        reanudando = true;
      }
    }
  }
  completa(i) {
    return this.visible[i] && this.contenido[i] === this.lineas[i];
  }
  get editor() {
    return vscode.window.visibleTextEditors.find((ed) => ed.document === this.doc);
  }
  guardar() {
    const todos = leerEstados();
    todos[this.clave] = { codigo: this.lineas.join("\n"), visible: this.visible, contenido: this.contenido, colas: this.colas, base: this.base, arreglar: this.arreglar, erratas: this.erratas, marcadas: [...this.marcadas], olvido: this.olvido };
    guardarEstados(todos);
  }
  borrarEstado() {
    const todos = leerEstados();
    delete todos[this.clave];
    guardarEstados(todos);
  }
  // posicion real en el documento: cuenta lineas, no letras, para que lo que el usuario
  // escriba en pausa (espacios, letras) se respete y no descoloque lo siguiente
  offset(i, col) {
    const p0 = this.doc.positionAt(this.base);
    let antes = 0;
    for (let k = 0; k < i; k++) if (this.visible[k]) antes++;
    const linea = p0.line + antes;
    let c = (antes === 0 ? p0.character : 0) + col;
    if (this.visible[i] && linea < this.doc.lineCount) {
      // si la linea tiene letras de mas (las puso el usuario), se escribe a continuacion de ellas
      const real = this.doc.lineAt(linea).text.length;
      const esperado = (antes === 0 ? p0.character : 0) + this.contenido[i].length;
      // lo del usuario suele ir antes del punto donde seguimos (escribe donde esta el cursor al pausar)
      c += real - esperado - (this.colas[i] || "").length;
    }
    return this.doc.offsetAt(new vscode.Position(linea, Math.max(0, c)));
  }
  // cambios que no son nuestros por encima de donde escribimos: se mueve el punto de partida
  vigilar() {
    this.propias = 0;
    this.escucha = vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document !== this.doc || this.propias > 0) return;
      for (const c of e.contentChanges) if (c.rangeOffset < this.base) this.base += c.text.length - c.rangeLength;
    });
  }
  soltar() { if (this.escucha) { this.escucha.dispose(); this.escucha = null; } }
  async aplicar(we) {
    this.propias++;
    try { await vscode.workspace.applyEdit(we); } finally { this.propias--; }
  }
  // va poco a poco hasta la posicion, como con las flechas: primero arriba/abajo y luego a los lados
  // el ritmo no es lineal: arranca y frena mas despacio, a veces deja la tecla pulsada (rafaga) y a veces duda
  async acercar(pos) {
    const ed = this.editor;
    if (!ed) return;
    // como una persona con las flechas: antes mira a donde va; los primeros toques sueltos, si es lejos
    // deja la tecla pulsada (repeticion del teclado, sin ir a tope), frena con toques al llegar y
    // a veces se pasa una o dos y vuelve
    const mover = async (desde, hasta, poner) => {
      const n = Math.abs(hasta - desde);
      if (n <= 1) return;
      const paso = hasta > desde ? 1 : -1;
      await dormir(azar(250, 550) * (n > 10 ? 1.4 : 1));
      const sueltos = 2 + Math.floor(Math.random() * 3);
      const pasarse = n > 5 && Math.random() < 0.25 ? 1 + Math.floor(Math.random() * 2) : 0;
      const total = n + pasarse;
      for (let j = 1; j <= total; j++) {
        poner(desde + paso * j);
        const quedan = total - j;
        let ms;
        if (n <= 8 || j <= sueltos) ms = azar(95, 175);            // toques sueltos
        else if (quedan <= 3) ms = azar(120, 220);                 // frena al llegar
        else ms = azar(55, 85);                                    // tecla pulsada
        if (Math.random() < 0.04) ms += azar(150, 400);            // duda un momento
        await dormir(ms);
      }
      if (pasarse) {
        await dormir(azar(200, 420));
        for (let j = 1; j <= pasarse; j++) { poner(desde + paso * (total - j)); await dormir(azar(110, 190)); }
      }
      await dormir(azar(120, 300));
    };
    const inicio = ed.selection.active;
    await mover(inicio.line, pos.line, (l) => {
      const p = new vscode.Position(l, Math.min(inicio.character, this.doc.lineAt(Math.min(l, this.doc.lineCount - 1)).text.length));
      ed.selection = new vscode.Selection(p, p);
      ed.revealRange(new vscode.Range(p, p), vscode.TextEditorRevealType.Default);
    });
    const ahora = ed.selection.active;
    if (ahora.line === pos.line) {
      const largo = this.doc.lineAt(pos.line).text.length;
      const ir = (c) => { const p = new vscode.Position(pos.line, c); ed.selection = new vscode.Selection(p, p); };
      const n = Math.abs(pos.character - ahora.character);
      // al final o al principio de la linea: tecla Fin / Inicio de un golpe
      if (n > 3 && (pos.character === largo || pos.character === 0)) { await dormir(azar(200, 450)); ir(pos.character); await dormir(azar(150, 300)); }
      else await mover(ahora.character, pos.character, ir);
    }
  }
  async insertar(i, col, texto, cursor) {
    reanudando = false;
    const o = this.offset(i, col);
    const pos = this.doc.positionAt(o);
    await this.acercar(pos);
    const we = new vscode.WorkspaceEdit();
    we.insert(this.doc.uri, pos, texto);
    await this.aplicar(we);
    const ed = this.editor;
    if (ed) {
      const fin = this.doc.positionAt(o + (cursor === undefined ? texto.length : cursor));
      ed.selection = new vscode.Selection(fin, fin);
      ed.revealRange(new vscode.Range(fin, fin), vscode.TextEditorRevealType.InCenter);
    }
  }
  // quita las ultimas n letras de la linea i
  async quitar(i, n) {
    reanudando = false;
    const col = this.contenido[i].length - n;
    const fin = this.offset(i, this.contenido[i].length);
    const a = this.doc.positionAt(fin - n);
    const b = this.doc.positionAt(fin);
    const we = new vscode.WorkspaceEdit();
    we.delete(this.doc.uri, new vscode.Range(a, b));
    await this.aplicar(we);
    this.contenido[i] = this.contenido[i].slice(0, col);
    this.guardar();
    const ed = this.editor;
    if (ed) ed.selection = new vscode.Selection(a, a);
  }
  // teclea algo (mal) al final de la linea i
  async teclearMal(i, s) {
    for (const c of s) {
      const anterior = this.contenido[i].slice(-1);
      await this.insertar(i, this.contenido[i].length, c);
      this.contenido[i] += c;
      this.guardar();
      await dormir(retardoLetra(c, anterior, false));
    }
  }
  // se da cuenta y borra (como Iker: muy rapido; 3 o mas deja pulsado retroceso)
  async corregir(i, n, deGolpe) {
    await dormir(entre(PERFIL.reaccion));
    if (deGolpe) await this.quitar(i, n);   // ctrl+retroceso
    else {
      for (let k = 0; k < n; k++) {
        await this.quitar(i, 1);
        if (n >= 3) await dormir(k === 0 ? azar(110, 190) : azar(26, 40));
        else await dormir(azar(45, 95));
      }
    }
    this.arreglar = null;
    this.guardar();
    await dormir(entre(PERFIL.tras_borrar));
  }
  // fallo de letra en texto[k]: tecla vecina, doble, cambiadas u omitida; a veces sigue unas letras sin verlo
  async falloLetra(i, texto, k) {
    const c = texto[k], sig = texto[k + 1] || "";
    const tipos = ["vecina", "vecina", "doble"];
    if (/[a-zñ]/i.test(sig) && sig !== c) tipos.push("cambio", "omision", "omision");
    // mayuscula: Shift pulsado de mas ("DEf", "EStado") o de menos
    if (/[A-ZÑ]/.test(c) && /[a-zñ]/.test(sig)) tipos.push("caso", "caso");
    else if (Math.random() < 0.3) tipos.push("caso");
    // duda: escribe bien un par de letras, las borra y las vuelve a poner igual
    if (/^[\wñ]{3}/i.test(texto.slice(k))) tipos.push("duda");
    const tipo = tipos[Math.floor(Math.random() * tipos.length)];
    let malo, usa;
    if (tipo === "caso") {
      malo = /[A-ZÑ]/.test(c) && /[a-zñ]/.test(sig) ? c + sig.toUpperCase() : c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase();
      usa = malo.length;
    } else if (tipo === "duda") {
      malo = texto.slice(k, k + 2 + Math.floor(Math.random() * 2));
      this.arreglar = { i, len: this.contenido[i].length };
      await this.teclearMal(i, malo);
      await this.corregir(i, malo.length, false);
      return;
    } else if (tipo === "vecina") {
      const v = VECINAS[c.toLowerCase()];
      if (!v || !v.length) return;
      malo = v[Math.floor(Math.random() * v.length)];
      if (c !== c.toLowerCase()) malo = malo.toUpperCase();
      usa = 1;
    } else if (tipo === "doble") { malo = c + c; usa = 1; }
    else if (tipo === "cambio") { malo = sig + c; usa = 2; }
    else { malo = sig; usa = 2; }
    // cuantas letras borra: sale de como corrige Iker
    let x = Math.random(), n = 1;
    for (const [j, q] of PERFIL.borrados.entries()) { if ((x -= q) <= 0) { n = j + 1; break; } }
    const mas = Math.max(0, n - malo.length);
    if (mas > 0) malo += texto.slice(k + usa, k + usa + mas).split(/[^\wñ]/i)[0];
    this.arreglar = { i, len: this.contenido[i].length };
    await this.teclearMal(i, malo);
    await this.corregir(i, malo.length, false);
  }
  // palabra entera mal (letra comida y a veces dos cambiadas): ctrl+retroceso y otra vez
  async falloPalabra(i, palabra) {
    const cs = [...palabra];
    cs.splice(1 + Math.floor(Math.random() * (cs.length - 2)), 1);
    if (cs.length > 3 && Math.random() < 0.5) {
      const j = 1 + Math.floor(Math.random() * (cs.length - 2));
      [cs[j], cs[j + 1]] = [cs[j + 1], cs[j]];
    }
    this.arreglar = { i, len: this.contenido[i].length };
    await this.teclearMal(i, cs.join(""));
    await this.corregir(i, cs.length, true);
  }
  // simbolo equivocado: Shift soltado antes de tiempo (8 en vez de "("), AltGr con la de al lado ([ por {)...
  async falloSimbolo(i, c) {
    const op = SIMBOLO_MAL[c];
    const malo = op[Math.floor(Math.random() * op.length)];
    this.arreglar = { i, len: this.contenido[i].length };
    await this.teclearMal(i, malo);
    await this.corregir(i, 1, false);
  }
  // cambio de idea: empieza a escribir otro nombre que ya salio (misma inicial), se da cuenta y ctrl+retroceso
  async falloIdea(i, palabra) {
    const otros = [...this.vistas.keys()].filter((w) => w.length >= 4 && w !== palabra && w[0] === palabra[0] && !palabra.startsWith(w) && !w.startsWith(palabra));
    if (!otros.length) return;
    const otro = otros[Math.floor(Math.random() * otros.length)];
    const trozo = otro.slice(0, 2 + Math.floor(Math.random() * (otro.length - 2)));
    this.arreglar = { i, len: this.contenido[i].length };
    await this.teclearMal(i, trozo);
    await dormir(azar(200, 600));
    await this.corregir(i, trozo.length, trozo.length >= 3);
  }
  // pausa para pensar en mitad de la linea, segun lo que viene (despues de "=", antes de "(", un nombre nuevo...)
  async pausaContexto(i, texto, k, pares, esComentario, inicioPalabra, entera, veces) {
    const hecho = this.contenido[i];
    if (!hecho.trim() || this.ultimaPausa === i + ":" + k) return;
    const c = texto[k], anterior = hecho.slice(-1), prev = hecho.trimEnd().slice(-1);
    let clave = null;
    if (esComentario) {
      if (inicioPalabra) clave = /[,.;:]/.test(prev) ? "comentarioComa" : "comentario";
    } else if (inicioPalabra) {
      if (prev === "=" || prev === "(" || prev === ":") clave = "tras" + prev;
      else clave = CLAVES.has(entera) ? "clave" : veces === 0 ? "nuevo" : "escrito";
    } else if (c === "(" && /[\w\]]/.test(anterior)) clave = "antes(";
    else if (c === "[") clave = "antes[";
    else if (c === "." && /[\w)\]]/.test(anterior) && /[A-Za-z_]/.test(texto[k + 1] || "")) clave = "antes.";
    else if (c === ":" || c === "{" || c === "," || c === "=") clave = "antes" + c;
    else if ((c === "\"" || c === "'") && pares.has(k)) clave = "antes\"";
    else if (/[)\]}]/.test(c)) clave = "antescierre";
    const r = clave && CONTEXTO[clave];
    if (!r || Math.random() > r[0]) return;
    this.ultimaPausa = i + ":" + k;
    this.desdePausa = 0;
    await dormir(entre(r[1]));
  }
  // crea la linea vacia y luego la escribe letra a letra (sangria de golpe)
  async escribirLinea(i, sin) {
    let texto = sin !== undefined ? sin : this.lineas[i];
    // errata que se descubre tarde: al definir una variable escribe el nombre mal (dos letras cambiadas
    // o la tecla de al lado), no se da cuenta y lo arregla cuando mas abajo lo escribe bien
    const def = texto.match(RE_DEFINE);
    if (!this.visible[i] && sin === undefined && this.marcadas.has(i) && def) {
      this.marcadas.delete(i);
      const bueno = def[2], cs = [...bueno];
      const sitios = sitiosErrata(bueno);
      if (sitios.length) {
        const j = sitios[Math.floor(Math.random() * sitios.length)];
        const v = VECINAS[cs[j]];
        if (Math.random() < 0.6 || !v || !v.length) [cs[j], cs[j + 1]] = [cs[j + 1], cs[j]];
        else cs[j] = v[Math.floor(Math.random() * v.length)];
        const malo = cs.join("");
        texto = def[1] + malo + texto.slice(def[1].length + bueno.length);
        this.erratas.push({ i, col: def[1].length, malo, bueno });
      }
    }
    // se corto en mitad de un fallo: quita lo mal escrito
    if (this.arreglar && this.arreglar.i === i && this.contenido[i].length > this.arreglar.len) {
      await this.quitar(i, this.contenido[i].length - this.arreglar.len);
      this.arreglar = null;
      this.guardar();
    }
    if (this.visible[i]) {
      // ya escrita entera o a medias (si se corto)
      if (this.contenido[i] === texto || this.contenido[i] === this.lineas[i]) return;
      if (!texto.startsWith(this.contenido[i])) return;
    } else {
      await this.insertar(i, 0, "\n");
      this.visible[i] = true;
      this.guardar();
      // al pulsar enter vs code deja la sangria de la linea de arriba (un nivel mas si acaba en ":")
      if (texto.trim()) {
        let p = i - 1;
        while (p >= 0 && !(this.visible[p] && this.contenido[p].trim())) p--;
        if (p >= 0) {
          const arriba = this.contenido[p];
          const unidad = /^\t/.test(arriba) || /^\t/.test(texto) ? "\t" : " ".repeat(this.tab || 4);
          let auto = arriba.match(/^\s*/)[0];
          if (/[:{(\[]\s*$/.test(arriba.replace(/#.*$/, ""))) auto += unidad;
          if (auto) {
            await this.insertar(i, 0, auto);
            this.contenido[i] = auto;
            this.guardar();
            // si esta linea va menos metida: borra niveles (como mayus+tab)
            const sang = texto.match(/^\s*/)[0];
            let comun = 0;
            while (comun < auto.length && auto[comun] === sang[comun]) comun++;
            if (comun < auto.length) await dormir(azar(150, 320));
            while (this.contenido[i].length > comun) {
              const n = Math.min(this.contenido[i].length - comun, unidad.length);
              await this.quitar(i, n);
              if (this.contenido[i].length > comun) await dormir(azar(90, 180));
            }
          }
          // se olvido los ":" de arriba: el enter no ha metido la sangria, se da cuenta,
          // sube a ponerlos y vuelve (la sangria la mete luego con el tabulador)
          if (this.olvido && this.olvido.i === p && texto.match(/^\s*/)[0].length > this.lineas[p].match(/^\s*/)[0].length) {
            await dormir(azar(500, 1300));
            await this.completar(p, this.contenido[p].length, ":");
            this.olvido = null;
            this.guardar();
            await dormir(azar(200, 450));
          }
        }
      }
    }
    // la sangria se mete pulsando tabulador: un golpe por nivel, no espacio a espacio
    const sangria = texto.match(/^\s*/)[0];
    while (this.contenido[i].length < sangria.length) {
      const resto = sangria.slice(this.contenido[i].length);
      const golpe = resto.startsWith("\t") ? "\t" : resto.slice(0, Math.min(resto.length, this.tab || 4));
      await this.insertar(i, this.contenido[i].length, golpe);
      this.contenido[i] += golpe;
      this.guardar();
      if (this.contenido[i].length < sangria.length) await dormir(azar(90, 180));
    }
    const lentas = marcarLentas(texto);
    // pausa para pensar antes de la linea: segun lo dificil que sea (lo obvio casi sin pausa)
    if (this.contenido[i].trim() === "") {
      const d = dificultad(texto);
      await dormir(d === 0 ? entre(PERFIL.inicio_linea) * 0.6 : entre(PERFIL.inicio_linea) + d * azar(300, 650));
      await this.vistazo(i, texto);
    }
    const pares = parejas(texto);
    const esComentario = /^(#|\/\/)/.test(texto.trim());
    // letras dentro de strings: texto normal, va algo mas rapido que el codigo
    const enTexto = new Array(texto.length).fill(false);
    for (const [a, b] of pares) if (texto[a] === "\"" || texto[a] === "'") for (let x = a + 1; x < b; x++) enTexto[x] = true;
    let rapida = 1;
    let corte = -1;
    let k = this.contenido[i].length;
    // a veces se olvida los ":" del final de un def/if/for... (se da cuenta en la linea de abajo)
    let fin = texto.length;
    if (this.contenido[i].trim() === "" && !this.olvido && sin === undefined && /^\s*(def|class|if|elif|else|for|while|try|except|finally|with)\b[^#]*:$/.test(texto) && Math.random() < OLVIDO_DOS_PUNTOS) {
      fin = texto.length - 1;
      this.olvido = { i };
      this.guardar();
    }
    while (k < fin) {
      const c = texto[k];
      const anterior = this.contenido[i].slice(-1);
      const inicioPalabra = /\w/.test(c) && !/\w/.test(anterior || "");
      let entera = "", veces = 0;
      if (inicioPalabra) {
        entera = (texto.slice(k).match(/^[A-Za-zñáéíóú_$][\wñáéíóú$]*/) || [""])[0];
        veces = this.vistas.get(entera) || 0;
      }
      // pausa para pensar en mitad de la linea (y en los nombres largos, a trozos)
      await this.pausaContexto(i, texto, k, pares, esComentario, inicioPalabra, entera, veces);
      if (k === corte) { corte = -1; this.desdePausa = 0; await dormir(entre(TROZOS.ms)); }
      if (inicioPalabra) {
        // cada palabra a su ritmo: las medidas tal cual; las tipicas y las ya escritas de memoria;
        // los nombres nuevos algo mas lentos; en comentarios y textos todo mas suelto que el codigo
        if (PALABRAS[entera]) rapida = PALABRAS[entera];
        else if (COMUNES.has(entera)) rapida = azar(0.55, 0.7);
        else if (veces >= 2) rapida = RITMO.memoria;
        else rapida = veces === 1 ? RITMO.segunda : RITMO.nuevo;
        if (esComentario) rapida *= RITMO.comentario;
        else if (enTexto[k]) rapida *= RITMO.texto;
        rapida *= azar(0.93, 1.07);
        this.vistas.set(entera, veces + 1);
        // nombres largos que no salen de memoria: a veces con una pausa en mitad
        corte = -1;
        if (entera.length >= 5 && !COMUNES.has(entera) && veces < 2 && !lentas[k] &&
            Math.random() < (entera.length >= 9 ? TROZOS.largo : TROZOS.medio)) corte = k + 2 + Math.floor(Math.random() * (entera.length - 3));
        // a veces empieza otro nombre parecido y cambia de idea
        if (!esComentario && !lentas[k] && !COMUNES.has(entera) && entera.length >= 3 && Math.random() < 0.025) await this.falloIdea(i, entera);
        // a veces la palabra entera sale mal
        const sola = (texto.slice(k).match(/^[A-Za-zñ]+/) || [""])[0];
        const pFallo = rapida < 0.8 ? PERFIL.fallos * 0.5 : PERFIL.fallos;
        if (!lentas[k] && sola.length >= 5 && Math.random() < pFallo * sola.length * PERFIL.palabra) await this.falloPalabra(i, sola);
      } else if (!/[\w$]/.test(c)) rapida = 1;
      // autocompletado con ctrl+espacio el 90% de las veces; las palabras muy cortas a mano
      // las palabras clave (return, import, while...) se escriben a mano, salen de memoria
      const suelta = inicioPalabra && !lentas[k] && !esComentario ? (texto.slice(k).match(/^[A-Za-z_]\w*/) || [""])[0] : "";
      const palabra = CLAVES.has(suelta) ? "" : suelta;
      if (palabra.length >= 5) {
        let n = 2 + Math.floor(Math.random() * 2);
        for (const l of palabra.slice(0, n)) {
          await this.insertar(i, this.contenido[i].length, l);
          this.contenido[i] += l;
          this.guardar();
          await dormir(azar(60, 140) * tempo);
        }
        k += n;
        let pos = this.doc.positionAt(this.offset(i, this.contenido[i].length));
        let idx = await indiceSugerencia(this.doc.uri, pos, palabra.slice(0, n), palabra);
        // si el menu saldria liado, teclea una letra mas y vuelve a mirar
        while (idx === -2 && n < palabra.length - 2) {
          const l = palabra[n];
          await this.insertar(i, this.contenido[i].length, l);
          this.contenido[i] += l;
          this.guardar();
          await dormir(azar(60, 140) * tempo);
          n++; k++;
          pos = this.doc.positionAt(this.offset(i, this.contenido[i].length));
          idx = await indiceSugerencia(this.doc.uri, pos, palabra.slice(0, n), palabra);
        }
        // si vs code no la sugiere bien, sigue tecleando normal
        if (idx < 0) continue;
        // si estas mirando otro archivo, no abre el menu alli: teclea normal
        const activo = vscode.window.activeTextEditor;
        if (!activo || activo.document.uri.toString() !== this.doc.uri.toString()) continue;
        await dormir(azar(150, 350));
        // abre el menu de sugerencias (ctrl+espacio), baja con flechas hasta la buena
        await vscode.commands.executeCommand("editor.action.triggerSuggest");
        await dormir(azar(400, 700));
        for (let b = 0; b < Math.max(idx, 0); b++) {
          await vscode.commands.executeCommand("selectNextSuggestion");
          await dormir(azar(180, 330));
        }
        await dormir(azar(200, 400));
        await vscode.commands.executeCommand("hideSuggestWidget");
        await this.insertar(i, this.contenido[i].length, palabra.slice(n));
        this.contenido[i] += palabra.slice(n);
        this.guardar();
        await dormir(azar(100, 250));
        k += palabra.length - n;
        continue;
      }
      // el cierre ya lo puso vs code al abrir: solo se salta (flecha a la derecha)
      if (this.colas[i] && c === this.colas[i][0] && !esComentario) {
        this.contenido[i] += c;
        this.colas[i] = this.colas[i].slice(1);
        this.guardar();
        const ed = this.editor;
        if (ed) { const pp = this.doc.positionAt(this.offset(i, this.contenido[i].length)); ed.selection = new vscode.Selection(pp, pp); }
        await dormir(retardoLetra(texto[k + 1] || c, c, lentas[k + 1], rapida));
        k++;
        continue;
      }
      // simbolo equivocado (Shift/AltGr/tecla de al lado), se borra y se pone el bueno
      if (!esComentario && !lentas[k] && SIMBOLO_MAL[c] && Math.random() < FALLO_SIMBOLO) await this.falloSimbolo(i, c);
      // al abrir ( [ { o comillas vs code pone ya el cierre y el cursor queda en medio
      if (pares.has(k) && !esComentario) {
        const cierre = texto[pares.get(k)];
        await this.insertar(i, this.contenido[i].length, c + cierre, 1);
        this.contenido[i] += c;
        this.colas[i] = cierre + this.colas[i];
        this.guardar();
        await dormir(retardoLetra(texto[k + 1] || c, c, lentas[k + 1], rapida));
        k++;
        continue;
      }
      // fallo de dedo en esta letra (se borra y se vuelve a escribir bien)
      const pFallo = rapida < 0.8 ? PERFIL.fallos * 0.5 : PERFIL.fallos;
      if (/[a-zñ]/i.test(c) && !lentas[k] && Math.random() < pFallo * (1 - PERFIL.palabra)) await this.falloLetra(i, texto, k);
      await this.insertar(i, this.contenido[i].length, c);
      this.contenido[i] += c;
      this.guardar();
      await dormir(retardoLetra(texto[k + 1] || c, c, lentas[k + 1], rapida));
      // de vez en cuando respira
      if (++this.desdePausa > azar(PERFIL.respirar.cada * 0.6, PERFIL.respirar.cada * 1.5)) {
        this.desdePausa = 0;
        await dormir(entre(PERFIL.respirar.ms));
      }
      k++;
    }
    await dormir(azar(150, 600));
    // acaba de escribir bien un nombre que mas arriba puso mal: se da cuenta y sube a arreglarlo
    if (this.contenido[i] === texto)
      for (const e of [...this.erratas]) if (e.i !== i && new RegExp("(?<![\\w])" + e.bueno + "(?![\\w])").test(texto)) await this.arreglarErrata(e);
  }
  // va a la palabra mal escrita, borra desde la primera letra mal y escribe el resto bien
  async arreglarErrata(e) {
    this.erratas = this.erratas.filter((x) => x !== e);
    this.guardar();
    if (!e || this.contenido[e.i].slice(e.col, e.col + e.malo.length) !== e.malo) return;
    let p = 0;
    while (p < e.malo.length && e.malo[p] === e.bueno[p]) p++;
    await dormir(azar(500, 1200));
    const finCol = e.col + e.malo.length;
    await this.acercar(this.doc.positionAt(this.offset(e.i, finCol)));
    await dormir(azar(250, 500));
    for (let n = finCol; n > e.col + p; n--) {
      const a = this.doc.positionAt(this.offset(e.i, n - 1)), b = this.doc.positionAt(this.offset(e.i, n));
      const we = new vscode.WorkspaceEdit();
      we.delete(this.doc.uri, new vscode.Range(a, b));
      await this.aplicar(we);
      this.contenido[e.i] = this.contenido[e.i].slice(0, n - 1) + this.contenido[e.i].slice(n);
      this.guardar();
      const ed = this.editor;
      if (ed) ed.selection = new vscode.Selection(a, a);
      await dormir(azar(60, 110));
    }
    await dormir(entre(PERFIL.tras_borrar));
    let col = e.col + p;
    for (const c of e.bueno.slice(p)) {
      const anterior = this.contenido[e.i][col - 1];
      await this.insertar(e.i, col, c);
      this.contenido[e.i] = this.contenido[e.i].slice(0, col) + c + this.contenido[e.i].slice(col);
      col++;
      this.guardar();
      await dormir(retardoLetra(c, anterior, false));
    }
    await dormir(azar(300, 700));
  }
  // antes de acabar: lo que se quedo sin arreglar (los ":" o un nombre mal) se arregla ya
  async arreglarPendientes() {
    if (this.olvido) {
      const p = this.olvido.i;
      this.olvido = null;
      if (this.contenido[p] + ":" === this.lineas[p]) { await dormir(azar(500, 1000)); await this.completar(p, this.contenido[p].length, ":"); }
      this.guardar();
    }
    while (this.erratas.length) await this.arreglarErrata(this.erratas[0]);
  }
  // a veces, antes de usar algo definido lejos (datos, una funcion), sube a mirarlo con las flechas,
  // lo selecciona un momento y vuelve
  async vistazo(i, texto) {
    const ed = this.editor;
    const activo = vscode.window.activeTextEditor;
    if (!ed || !activo || activo.document !== this.doc || Math.random() > 0.4) return;
    const aqui = this.doc.positionAt(this.offset(i, this.contenido[i].length));
    const nombres = [...new Set((texto.replace(/(["'])(?:\\.|(?!\1).)*\1/g, "").match(/[A-Za-z_]\w{2,}/g) || []))].filter((n) => !this.mirados.has(n));
    for (const n of nombres) {
      for (let l = 0; l < aqui.line - 6; l++) {
        const t = this.doc.lineAt(l).text;
        if (COMUNES.has(n)) break;
        const m = t.match(new RegExp("^\\s*(?:def\\s+" + n + "\\s*\\(|" + n + "\\s*=(?!=))"));
        if (!m) continue;
        this.mirados.add(n);
        const col = t.indexOf(n);
        await this.acercar(new vscode.Position(l, col));
        await dormir(azar(250, 500));
        const a = new vscode.Position(l, col), b = new vscode.Position(l, col + n.length);
        ed.selection = new vscode.Selection(a, b);
        await dormir(azar(700, 1500));
        ed.selection = new vscode.Selection(b, b);
        await dormir(azar(200, 400));
        await this.acercar(aqui);
        ed.selection = new vscode.Selection(aqui, aqui);
        await dormir(azar(300, 600));
        return;
      }
    }
  }
  // escribe un trozo dentro de una linea ya escrita
  async completar(i, col, trozo) {
    if (this.contenido[i] === this.lineas[i]) return;
    // por si se corto a mitad del trozo
    let hecho = 0;
    while (hecho < trozo.length && this.contenido[i].slice(col, col + hecho + 1) === trozo.slice(0, hecho + 1) && this.contenido[i].length - col - hecho - 1 >= this.lineas[i].length - col - trozo.length) hecho++;
    col += hecho;
    for (const c of trozo.slice(hecho)) {
      await this.insertar(i, col, c);
      const anterior = this.contenido[i][col - 1];
      this.contenido[i] = this.contenido[i].slice(0, col) + c + this.contenido[i].slice(col);
      col++;
      this.guardar();
      await dormir(retardoLetra(c, anterior, false));
    }
  }
}

async function escribirPlan(doc, codigo, aplazarFinal, existentes) {
  const ed0 = vscode.window.visibleTextEditors.find((x) => x.document === doc);
  const tab = ed0 && typeof ed0.options.tabSize === "number" ? ed0.options.tabSize : 4;
  const conTabuladores = ed0 && ed0.options.insertSpaces === false;
  let lineas = codigo.replace(/\n$/, "").split("\n");
  if (conTabuladores) {
    const unidad = /^( +)\S/m.test(codigo) ? Math.min(...codigo.split("\n").map((l) => (l.match(/^( +)\S/) || [, ""])[1].length).filter((x) => x > 0)) : tab;
    lineas = lineas.map((l) => { const m = l.match(/^( *)/)[1]; return "\t".repeat(Math.floor(m.length / unidad)) + " ".repeat(m.length % unidad) + l.slice(m.length); });
    codigo = lineas.join("\n") + "\n";
  }
  // si se corto y luego se toco el archivo: lo vacia y empieza de cero
  const e = leerEstados()[doc.uri.fsPath];
  if (e) {
    let texto = doc.getText().slice(0, e.base);
    e.visible.forEach((v, k) => { if (v) texto += e.contenido[k] + ((e.colas || [])[k] || "") + "\n"; });
    if (e.codigo !== lineas.join("\n") || texto !== doc.getText()) {
      const we = new vscode.WorkspaceEdit();
      we.delete(doc.uri, new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)));
      await vscode.workspace.applyEdit(we);
      const todos = leerEstados();
      delete todos[doc.uri.fsPath];
      guardarEstados(todos);
    }
  }
  // ya terminado de antes: no hacer nada
  if (!hayEstado(doc.uri.fsPath) && doc.getText().endsWith(codigo)) return aplazarFinal ? async () => {} : undefined;
  const D = new Documento(doc, lineas, existentes);
  D.tab = tab;
  D.vigilar();
  const n = lineas.length;
  const vacia = (i) => lineas[i].trim() === "";
  const comentario = (i) => /^\s*(#|\/\/)/.test(lineas[i]);
  // etiquetas de ejercicio tipo #10 van en su sitio, el resto de comentarios al final
  const etiqueta = (i) => /^(#|\/\/)\s*\d/.test(lineas[i]);

  // los comentarios van al final; como mucho uno (la mitad de las veces) se escribe en su sitio antes de acabar
  const enSitio = new Set();
  const candidatos = [];
  for (let i = 0; i < n; i++) if (comentario(i) && !etiqueta(i)) candidatos.push(i);
  if (candidatos.length && Math.random() < 0.5) enSitio.add(candidatos[Math.floor(Math.random() * candidatos.length)]);
  // lineas que van pegadas antes de cada linea (blancos y comentarios de encima)
  const previas = (i) => {
    const r = [];
    let k = i - 1;
    while (k >= 0 && !D.completa(k) && (vacia(k) || comentario(k))) {
      if (vacia(k) || etiqueta(k) || enSitio.has(k)) r.unshift(k);
      k--;
    }
    return r;
  };
  // a veces la linea se escribe sin el ultimo argumento con nombre y luego se vuelve a ponerlo
  let vueltas = 0;
  const aplazable = (i) => {
    const m = lineas[i].match(/, encoding="[^"]*"/) || (vueltas < 2 && Math.random() < 0.35 ? lineas[i].match(/, \w+=(?:'[^']*'|"[^"]*"|[\w.]+(?:\[[^\]]*\])?)(?=\)\s*$)/) : null);
    if (m) vueltas++;
    return m;
  };
  const mostrar = async (i, sin) => {
    const prev = previas(i);
    // una linea en blanco antes = empieza otro bloque: pausa para pensar lo siguiente
    if (prev.some((k) => vacia(k))) await dormir(azar(1400, 2400));
    for (const k of prev) await D.escribirLinea(k);
    await D.escribirLinea(i, sin);
  };

  // clasificar
  const imports = [];
  const funciones = [];
  const llamadas = [];
  for (let i = 0; i < n; i++) {
    const l = lineas[i];
    if (/^(import|from)\s/.test(l)) imports.push(i);
    else if (/^def\s/.test(l)) {
      const f = { cabecera: i, cuerpo: [] };
      let k = i + 1;
      while (k < n && (vacia(k) || /^\s/.test(lineas[k]))) { f.cuerpo.push(k); k++; }
      while (f.cuerpo.length && vacia(f.cuerpo[f.cuerpo.length - 1])) f.cuerpo.pop();
      funciones.push(f);
      i = k - 1;
    } else if (!vacia(i) && !comentario(i)) llamadas.push(i);
  }
  const modulo = (i) => lineas[i].replace(/^(import|from)\s+/, "").split(/[\s.,]/)[0];

  // import justo cuando hace falta (si la linea usa un modulo que aun no esta importado)
  const importarSiHace = async (i) => {
    for (const im of imports) {
      if (!D.visible[im] && new RegExp("\\b" + modulo(im) + "\\b").test(lineas[i])) {
        await dormir(500);
        await mostrar(im);
        await dormir(700);
      }
    }
  };
  // llamadas sueltas (lo que queremos hacer); a veces sin el ultimo argumento y luego se vuelve a ponerlo
  const escribirLlamadas = async (lista) => {
    const despues = [];
    for (const i of lista) {
      if (D.completa(i)) continue;
      await importarSiHace(i);
      const m = aplazable(i);
      if (m) { await mostrar(i, lineas[i].replace(m[0], "")); if (D.contenido[i] !== lineas[i]) despues.push({ i, col: m.index, trozo: m[0] }); }
      else await mostrar(i);
    }
    for (const m of despues) { await dormir(azar(700, 1300)); await D.completar(m.i, m.col, m.trozo); await dormir(azar(300, 600)); }
  };
  // rellenar el cuerpo de una funcion
  const rellenar = async (f) => {
    const mejoras = [];
    for (const i of f.cuerpo) {
      if (comentario(i)) {
        // comentario dentro de la funcion: en su sitio (si toca) o al final
        if (enSitio.has(i) && !D.completa(i)) { await dormir(azar(400, 900)); await D.escribirLinea(i); }
        continue;
      }
      if (vacia(i)) { await D.escribirLinea(i); await dormir(azar(1200, 2200)); continue; }
      await importarSiHace(i);
      // escribir sin el encoding y volver luego a ponerlo
      const m = aplazable(i);
      if (m) {
        await D.escribirLinea(i, lineas[i].replace(m[0], ""));
        if (D.contenido[i] !== lineas[i]) mejoras.push({ i, col: m.index, trozo: m[0] });
      } else {
        await D.escribirLinea(i);
      }
    }
    for (const m of mejoras) { await dormir(azar(500, 900)); await D.completar(m.i, m.col, m.trozo); await dormir(azar(300, 600)); }
    await dormir(azar(1800, 2800));
  };

  // cada archivo con un orden distinto, como haria una persona segun el ejercicio
  const estrategia = funciones.length === 0 ? "arriba" : (() => {
    const x = Math.random();
    return x < 0.4 ? "planificado" : x < 0.7 ? "funcion" : "arriba";
  })();
  if (estrategia === "planificado") {
    // primero las llamadas, luego el esqueleto con todas las cabeceras vacias y despues se rellena cada una
    await escribirLlamadas(llamadas);
    if (llamadas.length) await dormir(azar(2000, 3200));
    for (const f of funciones) { await mostrar(f.cabecera); await dormir(azar(900, 1600)); }
    await dormir(azar(1800, 2800));
    for (const f of funciones) await rellenar(f);
  } else if (estrategia === "funcion") {
    // cada funcion entera (cabecera y cuerpo) antes de pasar a la siguiente; las llamadas al final
    for (const f of funciones) { await mostrar(f.cabecera); await dormir(azar(500, 1100)); await rellenar(f); }
    await escribirLlamadas(llamadas);
  } else {
    // de arriba abajo, en orden; los imports de arriba a veces los primeros y a veces cuando hacen falta
    const importsPrimero = Math.random() < 0.5;
    if (importsPrimero) for (const im of imports) await mostrar(im);
    const deFuncion = new Map(funciones.map((f) => [f.cabecera, f]));
    for (let i = 0; i < n; i++) {
      const f = deFuncion.get(i);
      if (f) {
        if (!D.completa(i)) { await importarSiHace(i); await mostrar(i); await dormir(azar(500, 1100)); }
        await rellenar(f);
        i = f.cuerpo.length ? f.cuerpo[f.cuerpo.length - 1] : i;
      } else if (llamadas.includes(i)) await escribirLlamadas([i]);
    }
  }

  // 4. lo que quede: imports no usados y al final los comentarios
  const final = async () => {
    for (const im of imports) await mostrar(im);
    let primerComentario = true;
    for (let i = 0; i < n; i++) {
      if (D.completa(i)) continue;
      if (comentario(i) && primerComentario) { await dormir(azar(1200, 2000)); primerComentario = false; }
      if (comentario(i)) await dormir(azar(600, 1100));
      await D.escribirLinea(i);
    }
    await D.arreglarPendientes();
    D.borrarEstado();
    D.soltar();
  };
  if (aplazarFinal) return final;
  await final();
}


module.exports = { escribirPlan, leerEstados, guardarEstados, hayEstado, dormir, azar, espera, estado: () => ({ pausado, escribiendo }), set: (o) => { if ("pausado" in o) pausado = o.pausado; if ("escribiendo" in o) escribiendo = o.escribiendo; if ("almacen" in o) almacen = o.almacen; if ("velocidad" in o) velocidad = Math.max(0.25, Math.min(4, velocidad + o.velocidad)); } };
