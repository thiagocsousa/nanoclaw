#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""A suíte reconhece a trava de escalonamento, sem virar desculpa geral?

## Por que isto existe

Na passada de 29/12/2026 o Y12 somou 2 das 5 falhas duras, as duas "SEM
RESPOSTA em 240s". Nenhuma era da Lara. O turno 1 escalou e gravou `escalouEm`;
nos turnos 2 e 3 o classificador acertou — o log do host registra `intencao:
exames_preco, acao: responder, confiança 0.85` — e o host reteve o texto, que é
o que ele deve fazer enquanto a recepção não responde:

    [21:09:48] executor: conversa espera humano, texto retido
        intencao: "exames_preco"  esperandoDesde: "2026-12-29T21:09:26.981Z"

Eram as únicas 2 retenções da passada inteira e batiam exatamente com os 2
silêncios. O container viveu 536 s, estava vivo nos dois.

## O que este checador protege

A correção tem dois modos de errar e os dois já aconteceram nesta suíte:

1. **Falso positivo** (o estado anterior): cobrar resposta de turno retido.
2. **Falso negativo** (o risco novo): desculpar QUALQUER silêncio por haver um
   `escalouEm` em algum lugar. O SEM RESPOSTA é a falha dura mais comum daqui;
   um perdão largo demais a apagaria justamente onde ela importa.

A linha é o instante: só desculpa a trava que já estava de pé quando o turno foi
injetado. Roda em milissegundos, sem container e sem token.
"""
import importlib.util
import json
import sys
import tempfile
from pathlib import Path

sys.argv = ['x', '--listar']
spec = importlib.util.spec_from_file_location('tl', 'scripts/testar-lara.py')
tl = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tl)

falhas = []
MARCO = 1_000_000

# ---- a decisão ------------------------------------------------------------
casos = [
    # (travado, descrição, deve_desculpar)
    (MARCO - 20_000, 'trava de pé 20 s ANTES do turno (o caso do Y12)', True),
    (MARCO, 'trava gravada no mesmo instante do turno', True),
    (None, 'nenhuma trava — silêncio é falha dura, como sempre foi', False),
    (MARCO + 1, 'trava nascida DEPOIS do turno: é deste turno, não o inocenta',
     False),
    (MARCO + 60_000, 'trava 1 min depois do turno', False),
]
for travado, descricao, esperado in casos:
    obtido = tl.silencio_e_da_trava(travado, MARCO)
    if obtido != esperado:
        falhas.append(
            '%s → desculpou=%s, esperado %s' % (descricao, obtido, esperado)
        )

# ---- a leitura do arquivo do host ------------------------------------------
# ⚠️ Ler `slots_conversa.json` é metade do conserto: a outra metade é devolver
# None quando o arquivo não existe, está vazio ou é de outro chat. Devolver um
# número ali desculparia silêncio sem trava nenhuma.
with tempfile.TemporaryDirectory() as d:
    tl.GRUPO_DIR = Path(d)
    alvo = Path(d) / 'slots_conversa.json'
    chat = tl.CHAT

    if tl.espera_humano_desde() is not None:
        falhas.append('sem o arquivo, devolveu algo em vez de None')

    alvo.write_text('{', encoding='utf-8')
    if tl.espera_humano_desde() is not None:
        falhas.append('arquivo corrompido devolveu algo em vez de None')

    alvo.write_text(json.dumps({chat: {'quando': 123}}), encoding='utf-8')
    if tl.espera_humano_desde() is not None:
        falhas.append('conversa SEM `escalouEm` devolveu algo em vez de None')

    alvo.write_text(json.dumps({'outro@s.whatsapp.net': {'escalouEm': 999}}),
                    encoding='utf-8')
    if tl.espera_humano_desde() is not None:
        falhas.append('trava de OUTRO chat foi lida como desta conversa')

    alvo.write_text(json.dumps({chat: {'escalouEm': 42_000}}), encoding='utf-8')
    if tl.espera_humano_desde() != 42_000:
        falhas.append('não leu o `escalouEm` da conversa certa: %r'
                      % (tl.espera_humano_desde(),))

if falhas:
    print('%d problema(s):\n' % len(falhas))
    for f in falhas:
        print('  - %s' % f)
    sys.exit(1)
print('a trava desculpa o silêncio que ela causa, e só esse')
