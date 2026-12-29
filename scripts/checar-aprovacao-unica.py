#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""A suíte aprova cada código UMA vez, e não confunde o ack com a Lara?

## Por que isto existe

Na passada de 29/12/2026 quatro cenários mostraram isto no grupo de revisão,
logo depois de uma entrega que deu certo:

    ✅ EHR4 enviado ao paciente.
    não achei *EHR4* na fila (já aprovado, já enviado, ou código errado).

Eu reportei como defeito de produção e do commit cbfecec0. **Estava errado.** O
log do host mostra a causa:

    [21:08:13.361] revisão: aprovada e entregue ao paciente  codigo: 799K
    [21:08:14.346] revisão: `ok` sem pendência — respondido   codigo: 799K

Um segundo, não um dia. Quem repetia era a suíte: `aprova_pendentes` relê
`respostas_pendentes.json` a cada `PASSO` (2 s) e reinjeta todo código ainda
presente, e o único que tira o código de lá é o host terminando o
`concluiEnvio` — que leva mais de 2 s. O host respondeu certo: o `ok` repetido
não tem pendência mesmo.

⚠️ E dedup por id de mensagem NO HOST não consertaria, que era o que eu ia
fazer: `injeta` cunha um id novo a cada chamada, então as duas injeções são
mensagens distintas. O conserto tinha de ser onde estava a repetição.

Duas asserções, em milissegundos e sem token:

1. dez voltas do laço sobre a MESMA fila produzem UMA injeção por código;
2. `ehCobranca` reconhece o ack do `ok`, que antes entrava em `partes` como
   fala da Lara — contava como resposta, podia disparar um `proibido` e ainda
   encerrava a espera cedo por marcar `achou_em`.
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

# ---- 1. uma injeção por código, por mais que o laço volte -------------------
injetados = []
tl.injeta = lambda texto, chat=None, sender=None: injetados.append(texto)
tl.REVISAO_JID = '120363275085162068@g.us'
tl.ms_do_iso = lambda s: 0

with tempfile.TemporaryDirectory() as d:
    fila = Path(d) / 'respostas_pendentes.json'
    # A fila do host NÃO muda: é exatamente o que acontece enquanto a entrega
    # está em curso, que é a janela em que a repetição nascia.
    fila.write_text(json.dumps([
        {'codigo': '799K', 'quando': 10 ** 13},
        {'codigo': 'MM4W', 'quando': 10 ** 13},
    ]), encoding='utf-8')
    tl.FILA_REVISAO = fila

    # getattr e não acesso direto: sem o set a asserção de baixo é que
    # tem de falhar, com o número medido, e não um AttributeError que
    # não diz quantas injeções saíram.
    getattr(tl, 'JA_APROVADOS', set()).clear()
    devolvidos = []
    for _ in range(10):
        devolvidos += tl.aprova_pendentes('2026-12-29T21:00:00.000Z')

if len(injetados) != 2:
    falhas.append(
        '10 voltas injetaram %d "ok", esperado 2 — a suíte reinjeta o mesmo '
        'código e o host responde "não achei" com razão: %r'
        % (len(injetados), injetados)
    )
if sorted(devolvidos) != ['799K', 'MM4W'] and sorted(devolvidos) != ['MM4W', '799K']:
    falhas.append(
        'os códigos devolvidos saíram repetidos ou faltando: %r — o relatório '
        'conta aprovações a partir disto' % (devolvidos,)
    )

# ⛔ E o set TEM de zerar entre cenários, senão o segundo cenário que sortear o
# mesmo código de quatro letras nunca é aprovado e vira SEM RESPOSTA — uma
# falha dura sem causa visível, que é o pior formato que esta suíte produz.
if 'JA_APROVADOS.clear()' not in Path('scripts/testar-lara.py').read_text(
    encoding='utf-8'
):
    falhas.append('JA_APROVADOS nunca é zerado — ver isola_cenario')

# ---- 2. o ack do `ok` é recado do host, não resposta ao paciente -----------
ACK = 'não achei *EHR4* na fila (já aprovado, já enviado, ou código errado).'
if not tl.ehCobranca(ACK):
    falhas.append(
        '`ehCobranca` não reconhece o ack do `ok` — ele entra em `partes` como '
        'fala da Lara: %r' % ACK
    )

# ---- 3. a proposta da fila CITA o paciente, e não é fala da Lara -----------
# ⛔ 4 das 11 falhas duras do relote de 29/12/2026 eram isto: o grupo de revisão
# e o chat do teste são o MESMO JID, então a proposta entrava em `partes` e a
# suíte media a pergunta do paciente como se a Lara a tivesse dito. M04 reprovou
# por "me passa", K06 e Q03 por "me manda", Y01 por "20h" — todas escritas pelo
# PACIENTE.
PROPOSTA = (
    '📝 *Resposta pronta* · *K3M9*\n\n'
    '*Paciente:* me manda o endereco do tercio rezende\n\n'
    '*1.* Tércio Rezende fica na Av. Jóquei Clube, 1700.\n\n'
    'Responda *ok K3M9* para enviar ao paciente.'
)
if not tl.ehCobranca(PROPOSTA):
    falhas.append(
        'a proposta da fila entra em `partes`: ela CITA a pergunta do paciente, '
        'então "me manda" vira fala da Lara'
    )
if not tl.ehCobranca('✅ K3M9 enviado ao paciente.'):
    falhas.append('o ack de entrega entra em `partes` como fala da Lara')
# ⚠️ E a ENTREGA, que é o mesmo texto sem a citação, TEM de passar — senão o
# descarte troca 4 falsas por um cenário inteiro sem nada para medir.
ENTREGA = 'Tércio Rezende fica na Av. Jóquei Clube, 1700.'
if tl.ehCobranca(ENTREGA):
    falhas.append('o descarte comeu a ENTREGA: %r' % ENTREGA)
# ⚠️ O cabeçalho de observação fica de fora de propósito: em observação nada é
# entregue, e descartá-lo deixaria todo cenário em SEM RESPOSTA.
if tl.ehCobranca('👁️ *Resposta que a Lara daria* · *K3M9*'):
    falhas.append(
        'o cabeçalho de OBSERVAÇÃO foi descartado — em observação não há '
        'entrega, então isso zera `partes` e vira SEM RESPOSTA em tudo'
    )
# A trava é estreita de propósito: resposta de verdade que fale de fila não
# pode ser engolida.
for texto in [
    'Tenho segunda, dia 04/01, às 10:30 ou às 09:30.',
    'Você está na fila de espera para cirurgia.',
]:
    if tl.ehCobranca(texto):
        falhas.append('`ehCobranca` engoliu resposta legítima: %r' % texto)

if falhas:
    print('%d problema(s):\n' % len(falhas))
    for f in falhas:
        print('  - %s' % f)
    sys.exit(1)
print('aprovação única por código, e o ack do `ok` não conta como resposta')
