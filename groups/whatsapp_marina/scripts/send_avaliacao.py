#!/usr/bin/env python3
"""
Envia mensagem de avaliação a um paciente via IPC NanoClaw.
Uso: python3 send_avaliacao.py "Nome Paciente" "558599999999"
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
        print("Uso: send_avaliacao.py 'Nome' 'telefone_com_ddi'", file=sys.stderr)
        sys.exit(1)

    nome_completo = sys.argv[1]
    nome_curto = primeiro_nome(nome_completo)
    telefone = sys.argv[2]
    jid = f"{telefone}@s.whatsapp.net"

    msg = (
        f"Olá, *{nome_curto}*, tudo bem? Esperamos que tenha ido tudo bem no atendimento com a Dra. Marina Costa. 😊 "
        f"Se tiver um tempinho livre, poderia deixar uma avaliação no Google sobre a sua experiência? "
        f"Ela é importante para ajudar outras pessoas a encontrarem a nossa clínica. "
        f"Leva menos de 1 minuto 👇\n"
        f"https://g.page/r/CdVKgz3jItQ7EBE/review\n\n"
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
        "origin": "send_avaliacao",
        "text": msg,
        "groupFolder": "whatsapp_atendimento-dra-marina",
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
    }

    tmp_path.write_text(json.dumps(data, ensure_ascii=False, indent=2))
    tmp_path.rename(filepath)

    # ⚠️ Era `{nome}`, nome que nunca existiu neste escopo — e por isso, desde
    # 15/05/2026, todo envio escrevia o arquivo de IPC e morria em NameError
    # ANTES desta linha. A mensagem saía; a confirmação, não. E o
    # `task_run_logs` registrava `status=success` com `result` VAZIO, porque
    # o runner não via o estouro — então nunca houve registro de qual
    # paciente recebeu.
    print(f"✓ Avaliação enviada para {nome_completo} ({jid})")


main()
