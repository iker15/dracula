#!/bin/bash
# empaqueta una version por sistema: solo lleva los programas de ese sistema
set -e
cd "$(dirname "$0")"
for t in linux-x64 win32-x64; do
  otro=$([ $t = linux-x64 ] && echo win-x64 || echo linux-x64)
  cat > .vscodeignore <<IGN
*.vsix
build.sh
node_modules/@node-llama-cpp/linux-arm64/**
node_modules/@node-llama-cpp/linux-armv7l/**
node_modules/@node-llama-cpp/*-cuda/**
node_modules/@node-llama-cpp/*-cuda-ext/**
node_modules/@node-llama-cpp/*-vulkan/**
node_modules/@node-llama-cpp/$otro/**
node_modules/node-llama-cpp/llama/gitRelease.bundle
node_modules/node-llama-cpp/templates/**
IGN
  npx -y @vscode/vsce package --target $t --allow-missing-repository --skip-license -o dracula-$t.vsix
done
