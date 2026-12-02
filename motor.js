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

// animo: el ritmo cambia poco a poco (a ratos mas rapido, a ratos mas lento)
let animo = 1;
function cambiarAnimo() {
  animo += (Math.random() - 0.5) * 0.3;
  animo = Math.max(0.65, Math.min(1.5, animo));
}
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

// patrones generales de como teclea la gente (teclado espanol)
const conShift = "!\"·$%&/()=?¿^*¨;:_>ABCDEFGHIJKLMNÑOPQRSTUVWXYZ";
const conAltGr = "[]{}\\|@#~€¬";
const izquierda = "qwertasdfgzxcvb12345";
const parejasRapidas = ["de","en","es","er","re","la","el","ar","or","on","an","in","te","st","ri","ra","nt","co","ch","io","at","ur","se","ta","as","al","ad","ic","ro","ec","pr","im","po"];
// tiempo al azar con forma de campana tirada a la derecha (casi siempre normal, a veces lento)
function lognormal(mediana, dispersion) {
  const u = 1 - Math.random(), v = Math.random();
  const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  return mediana * Math.exp(dispersion * z);
}
const mano = (c) => izquierda.includes(c.toLowerCase()) ? "i" : "d";

function retardoLetra(c, anterior, lenta, inicioPalabra) {
  let t = lognormal(115, 0.35);
  // parejas de letras muy comunes y cambio de mano: mas rapido
  if (anterior && /[a-z]/i.test(anterior) && /[a-z]/i.test(c)) {
    if (parejasRapidas.includes((anterior + c).toLowerCase())) t *= 0.65;
    else if (mano(anterior) !== mano(c)) t *= 0.85;
    else if (anterior.toLowerCase() === c.toLowerCase()) t *= 1.1;
    else t *= 1.15;
  }
  if (inicioPalabra) t *= 1.35;
  // teclas con shift o altgr cuestan mas
  if (conShift.includes(c)) t += lognormal(110, 0.3);
  if (conAltGr.includes(c)) t += lognormal(220, 0.3);
  if (/[0-9]/.test(c)) t += lognormal(60, 0.3);
  // pensar antes de lo de dentro de ( [ {
  if (anterior && "([{".includes(anterior) && !")]}".includes(c)) t += lognormal(550, 0.35);
  // strings de formato: mirar bien lo que se escribe
  if (lenta && c !== "\"" && c !== "'") t += lognormal(170, 0.35);
  // espacio: normal casi siempre, a veces se para a pensar
  if (c === " ") t = Math.random() < 0.08 ? lognormal(750, 0.4) : lognormal(110, 0.4);
  return t * animo;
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
    this.base = doc.getText().length;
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
      e.visible.forEach((v, k) => { if (v) texto += e.contenido[k] + "\n"; });
      if (texto === doc.getText()) {
        this.visible = e.visible;
        this.contenido = e.contenido;
        this.base = e.base;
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
    todos[this.clave] = { codigo: this.lineas.join("\n"), visible: this.visible, contenido: this.contenido, base: this.base };
    guardarEstados(todos);
  }
  borrarEstado() {
    const todos = leerEstados();
    delete todos[this.clave];
    guardarEstados(todos);
  }
  offset(i, col) {
    let o = this.base;
    for (let k = 0; k < i; k++) if (this.visible[k]) o += this.contenido[k].length + 1;
    return o + col;
  }
  async insertar(i, col, texto) {
    reanudando = false;
    const pos = this.doc.positionAt(this.offset(i, col));
    const we = new vscode.WorkspaceEdit();
    we.insert(this.doc.uri, pos, texto);
    await vscode.workspace.applyEdit(we);
    const ed = this.editor;
    if (ed) {
      const fin = this.doc.positionAt(this.offset(i, col) + texto.length);
      ed.selection = new vscode.Selection(fin, fin);
      ed.revealRange(new vscode.Range(fin, fin), vscode.TextEditorRevealType.InCenter);
    }
  }
  // crea la linea vacia y luego la escribe letra a letra (sangria de golpe)
  async escribirLinea(i, sin) {
    const texto = sin !== undefined ? sin : this.lineas[i];
    if (this.visible[i]) {
      // ya escrita entera o a medias (si se corto)
      if (this.contenido[i] === texto || this.contenido[i] === this.lineas[i]) return;
      if (!texto.startsWith(this.contenido[i])) return;
    } else {
      await this.insertar(i, 0, "\n");
      this.visible[i] = true;
      this.guardar();
    }
    const sangria = texto.match(/^\s*/)[0];
    if (this.contenido[i].length < sangria.length) {
      await this.insertar(i, this.contenido[i].length, sangria.slice(this.contenido[i].length));
      this.contenido[i] = sangria;
      this.guardar();
    }
    const lentas = marcarLentas(texto);
    // pausa para pensar antes de la linea, mas larga si es complicada
    const dificil = /[(){}\[\]%=]/.test(texto) && texto.trim().length > 25;
    await dormir(dificil && Math.random() < 0.5 ? azar(700, 1600) : azar(120, 500));
    let k = this.contenido[i].length;
    while (k < texto.length) {
      const c = texto[k];
      const anterior = this.contenido[i].slice(-1);
      const inicioPalabra = /\w/.test(c) && !/\w/.test(anterior || "");
      if (inicioPalabra) cambiarAnimo();
      // autocompletado con ctrl+espacio el 90% de las veces; las palabras muy cortas a mano
      const palabra = inicioPalabra && !lentas[k] && !/^(#|\/\/)/.test(texto.trim()) ? (texto.slice(k).match(/^[A-Za-z_]\w*/) || [""])[0] : "";
      if (palabra.length >= 5) {
        let n = 2 + Math.floor(Math.random() * 2);
        for (const l of palabra.slice(0, n)) {
          await this.insertar(i, this.contenido[i].length, l);
          this.contenido[i] += l;
          this.guardar();
          await dormir(azar(60, 140) * animo);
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
          await dormir(azar(60, 140) * animo);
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
      await this.insertar(i, this.contenido[i].length, c);
      this.contenido[i] += c;
      this.guardar();
      await dormir(retardoLetra(c, anterior, lentas[k], inicioPalabra));
      k++;
    }
    await dormir(azar(150, 450));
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
      await dormir(retardoLetra(c, anterior, false, false));
    }
  }
}

async function escribirPlan(doc, codigo, aplazarFinal, existentes) {
  const lineas = codigo.replace(/\n$/, "").split("\n");
  // si se corto y luego se toco el archivo: lo vacia y empieza de cero
  const e = leerEstados()[doc.uri.fsPath];
  if (e) {
    let texto = doc.getText().slice(0, e.base);
    e.visible.forEach((v, k) => { if (v) texto += e.contenido[k] + "\n"; });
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
  const mostrar = async (i, sin) => {
    for (const k of previas(i)) await D.escribirLinea(k);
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
  for (const i of llamadas) await mostrar(i);
  if (llamadas.length) await dormir(azar(800, 1300));

  // 2. esqueleto: todas las cabeceras vacias
  for (const f of funciones) { await mostrar(f.cabecera); await dormir(azar(400, 900)); }
  await dormir(azar(700, 1200));

  // 3. rellenar cada funcion
  for (const f of funciones) {
    const mejoras = [];
    for (const i of f.cuerpo) {
      if (comentario(i)) continue;
      if (vacia(i)) { await D.escribirLinea(i); await dormir(azar(300, 900)); continue; }
      // import justo cuando hace falta
      for (const im of imports) {
        if (!D.visible[im] && new RegExp("\\b" + modulo(im) + "\\b").test(lineas[i])) {
          await dormir(500);
          await mostrar(im);
          await dormir(700);
        }
      }
      // escribir sin el encoding y volver luego a ponerlo
      const m = lineas[i].match(/, encoding="[^"]*"/);
      if (m) {
        await D.escribirLinea(i, lineas[i].replace(m[0], ""));
        if (D.contenido[i] !== lineas[i]) mejoras.push({ i, col: m.index, trozo: m[0] });
      } else {
        await D.escribirLinea(i);
      }
    }
    for (const m of mejoras) { await dormir(azar(500, 900)); await D.completar(m.i, m.col, m.trozo); await dormir(azar(300, 600)); }
    await dormir(azar(600, 1100));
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
  };
  if (aplazarFinal) return final;
  await final();
}


module.exports = { escribirPlan, leerEstados, guardarEstados, hayEstado, dormir, azar, espera, estado: () => ({ pausado, escribiendo }), set: (o) => { if ("pausado" in o) pausado = o.pausado; if ("escribiendo" in o) escribiendo = o.escribiendo; if ("almacen" in o) almacen = o.almacen; if ("velocidad" in o) velocidad = Math.max(0.25, Math.min(4, velocidad + o.velocidad)); } };
