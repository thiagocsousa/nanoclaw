#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""O `isola_cenario` derruba o container, e com o nome que o HOST usa?

## Por que isto existe

Em 26/12/2026 mediu-se que a passada degradava com o COMPRIMENTO da fila. Os
mesmos 40 cenários, mesmo código, mesma janela, rodando numa fila de 40 em vez
de dentro da de 131:

    melhorou na fila curta:  9
    piorou:                  0
    igual:                  31

Nove a zero — nao-determinismo do modelo daria falhas nos DOIS sentidos.

A causa era o `isola_cenario` apagar os arquivos do host e as mensagens do chat
e NAO derrubar o container: a sessao do agente atravessava todos os cenarios, e
depois de 100 a thread carregava os 100. O host ficava isolado e o modelo nao.

## O que este checador protege

O NOME. O host faz `group.folder.replace(/[^a-zA-Z0-9-]/g, '-')`, entao o
underscore da pasta vira hifen no container. A primeira versao do conserto
filtrava pelo nome da pasta e, num teste contra a VM, matou um container de
mentira e deixou o real vivo — o conserto teria sido inocuo e silencioso.

Roda sem docker e sem rede: so confere a derivacao do prefixo e que
`isola_cenario` chama a derrubada.
"""
import importlib.util
import pathlib
import re
import sys

sys.argv = ["x", "--listar"]
spec = importlib.util.spec_from_file_location("tl", "scripts/testar-lara.py")
tl = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tl)

# 1. o prefixo segue a MESMA regra do container-runner.ts
runner = pathlib.Path("src/container-runner.ts").read_text(encoding="utf-8")
assert "replace(/[^a-zA-Z0-9-]/g, '-')" in runner, (
    "a regra de nome mudou no container-runner.ts: reveja o prefixo"
)
assert "`nanoclaw-agent-${safeName}-${Date.now()}`" in runner, (
    "o formato do nome mudou no container-runner.ts"
)
esperado = "nanoclaw-agent-" + re.sub(r"[^a-zA-Z0-9-]", "-", tl.GRUPO_DIR.name)
print("prefixo do runner  :", tl.PREFIXO_CONTAINER)
print("prefixo esperado   :", esperado)
assert tl.PREFIXO_CONTAINER == esperado, "o prefixo divergiu da regra do host"

# 2. o underscore da pasta REALMENTE vira hifen — o erro que quase passou
assert "_" in tl.GRUPO_DIR.name, "a pasta deixou de ter underscore; reveja o teste"
assert "_" not in tl.PREFIXO_CONTAINER, (
    "o prefixo ainda tem underscore: nao casaria com o container real"
)

# 3. `isola_cenario` chama a derrubada
fonte = pathlib.Path("scripts/testar-lara.py").read_text(encoding="utf-8")
corpo = fonte[fonte.index("def isola_cenario("):]
corpo = corpo[: corpo.index("\ndef ", 1)]
assert "derruba_container()" in corpo, (
    "isola_cenario parou de derrubar o container: a sessao do agente volta a "
    "atravessar os cenarios, e a passada mede a fila em vez do cenario"
)

print("\nOK: prefixo derivado como o host deriva, sem underscore, e chamado "
      "pelo isola_cenario.")
