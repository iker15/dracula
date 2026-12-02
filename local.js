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

async function resolverLocal(dir, carpeta, archivoActual, enunciado, instrucciones) {
  const { getLlama, LlamaChatSession } = await lib();
  if (!llama) llama = await getLlama({ gpu: false });
  if (process.env.DRACULA_DEBUG) console.log("gpu:", llama.gpu);
  if (!modelo) modelo = await llama.loadModel({ modelPath: await rutaModelo(dir) });
  const contexto = await modelo.createContext({ contextSize: { max: 16384 } });
  try {
    const sesion = new LlamaChatSession({ contextSequence: contexto.getSequence(), systemPrompt: instrucciones });
    const gramatica = await llama.createGrammarForJsonSchema({
      type: "object",
      properties: { archivos: { type: "array", minItems: 1, items: { type: "object", properties: { ruta: { type: "string" }, contenido: { type: "string" } }, required: ["ruta", "contenido"] } } },
      required: ["archivos"],
    });
    const codigo = leerContexto(carpeta, archivoActual);
    const pregunta = (codigo ? "CODIGO DEL PROYECTO:\n" + codigo + "\n\n" : "") + "El enunciado esta en: " + path.relative(carpeta, archivoActual) + "\n\nENUNCIADO:\n" + enunciado;
    const res = await sesion.prompt(pregunta, { grammar: gramatica, temperature: 0.2, maxTokens: 4000 });
    return gramatica.parse(res).archivos;
  } finally {
    await contexto.dispose();
  }
}

// suelta la memoria cuando termina
async function liberar() {
  if (modelo) { await modelo.dispose(); modelo = null; }
}

module.exports = { rutaModelo, modeloDescargado, leerContexto, resolverLocal, liberar };
