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
  let t = lognormal(PERFIL.ms[k], PERFIL.sigma) * pulso() * f;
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
    todos[this.clave] = { codigo: this.lineas.join("\n"), visible: this.visible, contenido: this.contenido, colas: this.colas, base: this.base, arreglar: this.arreglar };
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
    const mover = async (desde, hasta, poner) => {
      const n = Math.abs(hasta - desde);
      if (n <= 1) return;
      const paso = hasta > desde ? 1 : -1;
      let rafaga = 0;
      for (let j = 1; j <= n; j++) {
        poner(desde + paso * j);
        const t = j / n;
        let ms = azar(30, 55) * (0.55 + 0.9 * (1 - Math.sin(Math.PI * t)));
        if (rafaga > 0) { rafaga--; ms = azar(14, 24); }
        else if (n > 6 && Math.random() < 0.12) rafaga = Math.floor(azar(3, 9));
        else if (Math.random() < 0.05) ms += azar(120, 320);
        await dormir(ms);
      }
    };
    const inicio = ed.selection.active;
    await mover(inicio.line, pos.line, (l) => {
      const p = new vscode.Position(l, Math.min(inicio.character, this.doc.lineAt(Math.min(l, this.doc.lineCount - 1)).text.length));
      ed.selection = new vscode.Selection(p, p);
      ed.revealRange(new vscode.Range(p, p), vscode.TextEditorRevealType.Default);
    });
    const ahora = ed.selection.active;
    if (ahora.line === pos.line) {
      await mover(ahora.character, pos.character, (c) => {
        const p = new vscode.Position(pos.line, c);
        ed.selection = new vscode.Selection(p, p);
      });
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
    const tipo = tipos[Math.floor(Math.random() * tipos.length)];
    let malo, usa;
    if (tipo === "vecina") {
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
  // crea la linea vacia y luego la escribe letra a letra (sangria de golpe)
  async escribirLinea(i, sin) {
    const texto = sin !== undefined ? sin : this.lineas[i];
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
    let rapida = 1;
    let k = this.contenido[i].length;
    while (k < texto.length) {
      const c = texto[k];
      const anterior = this.contenido[i].slice(-1);
      const inicioPalabra = /\w/.test(c) && !/\w/.test(anterior || "");
      if (inicioPalabra) {
        // palabras tipicas o ya escritas varias veces: de memoria, mas rapido y con menos fallos
        const entera = (texto.slice(k).match(/^[A-Za-zñ_$][\wñ$]*/) || [""])[0];
        const veces = this.vistas.get(entera) || 0;
        rapida = COMUNES.has(entera) || veces >= 2 ? azar(0.55, 0.7) : veces === 1 ? 0.85 : 1;
        this.vistas.set(entera, veces + 1);
        // a veces la palabra entera sale mal
        const sola = (texto.slice(k).match(/^[A-Za-zñ]+/) || [""])[0];
        const pFallo = rapida < 0.8 ? PERFIL.fallos * 0.5 : PERFIL.fallos;
        if (!lentas[k] && sola.length >= 5 && Math.random() < pFallo * sola.length * PERFIL.palabra) await this.falloPalabra(i, sola);
      } else if (!/[\w$]/.test(c)) rapida = 1;
      // autocompletado con ctrl+espacio el 90% de las veces; las palabras muy cortas a mano
      const palabra = inicioPalabra && !lentas[k] && !esComentario ?(texto.slice(k).match(/^[A-Za-z_]\w*/) || [""])[0] : "";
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

  // lineas que van pegadas antes de cada linea (blancos y comentarios de encima)
  const previas = (i) => {
    const r = [];
    let k = i - 1;
    while (k >= 0 && !D.completa(k) && (vacia(k) || comentario(k))) {
      if (vacia(k) || etiqueta(k)) r.unshift(k);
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

  // 1. primero las llamadas (lo que queremos hacer)
  const despues = [];
  for (const i of llamadas) {
    const m = aplazable(i);
    if (m) { await mostrar(i, lineas[i].replace(m[0], "")); if (D.contenido[i] !== lineas[i]) despues.push({ i, col: m.index, trozo: m[0] }); }
    else await mostrar(i);
  }
  for (const m of despues) { await dormir(azar(700, 1300)); await D.completar(m.i, m.col, m.trozo); await dormir(azar(300, 600)); }
  if (llamadas.length) await dormir(azar(2000, 3200));

  // 2. esqueleto: todas las cabeceras vacias
  for (const f of funciones) { await mostrar(f.cabecera); await dormir(azar(900, 1600)); }
  await dormir(azar(1800, 2800));

  // 3. rellenar cada funcion
  for (const f of funciones) {
    const mejoras = [];
    for (const i of f.cuerpo) {
      if (comentario(i)) continue;
      if (vacia(i)) { await D.escribirLinea(i); await dormir(azar(1200, 2200)); continue; }
      // import justo cuando hace falta
      for (const im of imports) {
        if (!D.visible[im] && new RegExp("\\b" + modulo(im) + "\\b").test(lineas[i])) {
          await dormir(500);
          await mostrar(im);
          await dormir(700);
        }
      }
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
    D.borrarEstado();
    D.soltar();
  };
  if (aplazarFinal) return final;
  await final();
}


module.exports = { escribirPlan, leerEstados, guardarEstados, hayEstado, dormir, azar, espera, estado: () => ({ pausado, escribiendo }), set: (o) => { if ("pausado" in o) pausado = o.pausado; if ("escribiendo" in o) escribiendo = o.escribiendo; if ("almacen" in o) almacen = o.almacen; if ("velocidad" in o) velocidad = Math.max(0.25, Math.min(4, velocidad + o.velocidad)); } };
