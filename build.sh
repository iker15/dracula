#!/bin/bash
# empaqueta una version por sistema: solo lleva los programas de ese sistema
set -e
cd "$(dirname "$0")"
for t in linux-x64 win32-x64; do
  otro=$([ $t = linux-x64 ] && echo win-x64 || echo linux-x64)
  cat > .vscodeignore <<IGN
*.vsix
build.sh
detalle.jpg
pruebas/**
node_modules/@node-llama-cpp/linux-arm64/**
node_modules/@node-llama-cpp/linux-armv7l/**
node_modules/@node-llama-cpp/*-cuda/**
node_modules/@node-llama-cpp/*-cuda-ext/**
node_modules/@node-llama-cpp/*-vulkan/**
node_modules/@node-llama-cpp/$otro/**
node_modules/node-llama-cpp/llama/gitRelease.bundle
node_modules/node-llama-cpp/templates/**
**/*.map
**/*.d.ts
**/*.lib
**/yarn.lock
node_modules/**/[Rr][Ee][Aa][Dd][Mm][Ee]*
**/CHANGELOG.md
# dentro de vs code las librerias de cpu con avx2 reservan un bloque enorme y vs code se cae: solo van la sse42 y la x64
node_modules/@node-llama-cpp/*/bins/*/*ggml-cpu-alderlake.*
node_modules/@node-llama-cpp/*/bins/*/*ggml-cpu-zen4.*
node_modules/@node-llama-cpp/*/bins/*/*ggml-cpu-sapphirerapids.*
node_modules/@node-llama-cpp/*/bins/*/*ggml-cpu-icelake.*
node_modules/@node-llama-cpp/*/bins/*/*ggml-cpu-cascadelake.*
node_modules/@node-llama-cpp/*/bins/*/*ggml-cpu-cooperlake.*
node_modules/@node-llama-cpp/*/bins/*/*ggml-cpu-cannonlake.*
node_modules/@node-llama-cpp/*/bins/*/*ggml-cpu-skylakex.*
node_modules/@node-llama-cpp/*/bins/*/*ggml-cpu-haswell.*
node_modules/@node-llama-cpp/*/bins/*/*ggml-cpu-ivybridge.*
node_modules/@node-llama-cpp/*/bins/*/*ggml-cpu-piledriver.*
node_modules/@node-llama-cpp/*/bins/*/*ggml-cpu-sandybridge.*
IGN
  npx -y @vscode/vsce package --target $t --allow-missing-repository -o dracula-$t.vsix
done
