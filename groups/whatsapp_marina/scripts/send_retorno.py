#!/usr/bin/env python3
"""
Envia mensagem de retorno anual a um paciente via IPC NanoClaw.
Uso: python3 send_retorno.py "Nome Paciente" "558599999999"
"""

import json
import random
import string
import sys
import time
from pathlib import Path

from nome_paciente import primeiro_nome
from clinica import assinatura


def main():
    if len(sys.argv) < 3:
        print("Uso: send_retorno.py 'Nome' 'telefone_com_ddi'", file=sys.stderr)
        sys.exit(1)

    nome_completo = sys.argv[1]
    nome_curto = primeiro_nome(nome_completo)
    telefone = sys.argv[2]
    jid = f"{telefone}@s.whatsapp.net"

    msg = (
        f"Olá, *{nome_curto}*, tudo bem? 👁️\n"
        f"Percebemos que faz mais de um ano desde a sua última consulta com a Dra. Marina Costa. "
        f"A saúde ocular precisa de atenção contínua — o acompanhamento anual é essencial para "
        f"identificar precocemente condições como glaucoma, catarata e outras alterações que muitas "
        f"vezes não apresentam sintomas no início.\n"
        f"Sua visão merece cuidado. Gostaria de agendar uma consulta de retorno com a Dra. Marina Costa?\n\n"
        + assinatura()
    )

    messages_dir = Path("/workspace/ipc/messages")
    messages_dir.mkdir(parents=True, exist_ok=True)

    suffix = "".join(random.choices(string.ascii_lowercase + string.digits, k=6))
    filename = f"{int(time.time() * 1000)}-{suffix}.json"
    filepath = messages_dir / filename
    tmp_path = Path(str(filepath) + ".tmp")

    data = {
        "type": "message",
        "chatJid": jid,
        # ⛔ A origem. Sem ela o host não sabe que a resposta do paciente
        # pertence a este pipeline, e um "ok" vira "Só um instante." na fila.
        # E, até 22/10/2026, este script só não era bloqueado pelo gate de DM
        # porque `patientDmBlocked` olha a pasta de ONDE O ARQUIVO SAIU
        # (whatsapp_marina), não a do destino — funcionava por acidente da
        # hospedagem. Ver docs/RESPOSTA-A-PIPELINE.md.
        "origin": "send_retorno",
        "text": msg,
        "groupFolder": "whatsapp_atendimento-dra-marina",
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
    }

    tmp_path.write_text(json.dumps(data, ensure_ascii=False, indent=2))
    tmp_path.rename(filepath)

    # ⚠️ Mesmo estrago do `send_avaliacao.py`: `nome` nunca existiu neste
    # escopo, então desde 15/05/2026 o retorno anual escrevia o IPC, mandava
    # a mensagem e morria em NameError antes de confirmar. Achado em
    # 07/11/2026 só porque renderizei os dois de ponta a ponta — a leitura
    # do primeiro não teria encontrado o segundo.
    print(f"✓ Retorno anual enviado para {nome_completo} ({jid})")
    # Última linha é o que o agent-runner parseia. Sem ela ele loga "output is
    # not valid JSON" e trata como erro de script — o efeito é o mesmo (agente
    # não acordado), mas o log passa a mentir sobre uma execução que deu certo.
    print(json.dumps({"wakeAgent": False}))


main()
