#!/usr/bin/env python3
"""Manda UMA orientação pós-operatória. Texto 100% fixo da médica.

Uso: python3 send_pre_op.py "Nome" "telefone" "CIRURGIA X" "16/12/2026"

⛔ NENHUM CONTEÚDO É GERADO POR LLM. O texto vem de `textos_pre_op.py`, que é
o documento da Dra. Marina. É o que torna este script elegível a falar com
paciente — o core só aceita `origin` da allowlist, e a allowlist existe para
que a única coisa que chegue ao paciente seja template conferido por gente.

⛔ SEM TEXTO PARA A CIRURGIA = NÃO MANDA NADA e sai com erro. Hoje é o caso da
LASIK. Mandar o texto de outra cirurgia seria pior que o silêncio.

⚠️ ESTE SCRIPT EXISTE PARA O ESCALONAMENTO. O coletor podia escrever as
mensagens direto, mas aí sairiam todas no mesmo segundo — cara de disparo em
massa, que é o que faz a Meta bloquear. Então o coletor AGENDA uma task `once`
por paciente, com 60 a 180 s entre elas, e cada task roda isto. Sleep dentro
do coletor não serviria: o container tem teto de 180 s no pré-check, e duas
esperas já estourariam.

Imprime {"wakeAgent": false} — envio mecânico, o agente não deve ser acordado.
"""
import json
import random
import string
import sys
import time
from pathlib import Path

import textos_pre_op

IPC_MESSAGES_DIR = Path("/workspace/ipc/messages")
GROUP_FOLDER = "whatsapp_atendimento-dra-marina"
ORIGIN = "send_pre_op"


def rand_id(n=6):
    return "".join(random.choices(string.ascii_lowercase + string.digits, k=n))


def main():
    if len(sys.argv) < 5:
        print("Uso: send_pre_op.py 'Nome' 'telefone' 'CIRURGIA X' 'dd/mm/aaaa'",
              file=sys.stderr)
        print(json.dumps({"wakeAgent": False}))
        sys.exit(1)

    nome, telefone, cirurgia, data = (sys.argv[1], sys.argv[2],
                                      sys.argv[3], sys.argv[4])

    msg = textos_pre_op.texto(cirurgia, nome, data)
    if not msg:
        print("ERRO: não há texto pós-operatório para %r — nada enviado."
              % cirurgia, file=sys.stderr)
        print(json.dumps({"wakeAgent": False}))
        sys.exit(1)

    # ⚠️ O 9º dígito NÃO é adivinhado aqui. O resolver de JID do core trata
    # isso, e tentar corrigir o número neste script já produziu "sent" para
    # ninguém no passado.
    jid = "%s@s.whatsapp.net" % "".join(c for c in telefone if c.isdigit())

    IPC_MESSAGES_DIR.mkdir(parents=True, exist_ok=True)
    fp = IPC_MESSAGES_DIR / ("%d-%s.json" % (int(time.time() * 1000), rand_id()))
    tmp = Path(str(fp) + ".tmp")
    tmp.write_text(json.dumps({
        "type": "message",
        "origin": ORIGIN,
        "chatJid": jid,
        "text": msg,
        "groupFolder": GROUP_FOLDER,
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.rename(fp)

    print(json.dumps({"wakeAgent": False}))


main()
