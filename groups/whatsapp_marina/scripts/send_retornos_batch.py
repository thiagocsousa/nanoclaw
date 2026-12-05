#!/usr/bin/env python3
"""
Agenda o envio escalonado das mensagens de retorno anual.
Lê pending_retorno.json, valida a janela (hoje), aplica a seleção e cria uma
task IPC 'once' por paciente com delay aleatório (60-180s) entre envios.
Uso: python3 send_retornos_batch.py "1,3,5" | "todos" | "nenhum"

⛔ QUEM CHAMA ISTO, desde 04/12/2026, é o próprio `retorno_anual.py`, com
"todos" — e as travas que decidem quem entra na lista moram LÁ (exclusão,
inativo, um por aparelho, teto diário), não aqui. Este script agenda o que
recebe. Antes dessa data ele era o passo manual depois de "quais devem
receber?" no grupo: rodou em maio–julho/2026 (7 envios, o último em 15/07) e
nunca mais — 31 listas sem resposta depois disso. A seleção por números
continua valendo para uso à mão; o caminho normal não passa mais por gente.
"""

import json
import os
import random
import string
import sys
import time
from datetime import date, datetime, timedelta
from pathlib import Path

PENDING_FILE = Path("/workspace/group/pending_retorno.json")
IPC_TASKS_DIR = Path("/workspace/ipc/tasks")

# ⛔ A tabela de feriados e a regra de hora civil SAÍRAM daqui em 05/12/2026,
# para `janela_envio.py`. Elas moravam só neste arquivo, e o
# `send_avaliacoes_batch.py` — mesma pasta, mesmo problema — não tinha
# nenhuma: agendava de `now`, sempre. Duas cópias na mesma pasta é o caso em
# que duplicar não se justifica (aqui existe mount comum, logo módulo comum).
#
# ⚠️ Mudança de comportamento, pequena e proposital: fim de semana empurrava
# para 13h do próximo dia útil; agora empurra para ~9h. O coletor roda às 13h
# em dia útil, então o caminho normal é inalterado — sai na hora.
from janela_envio import TZ_OFFSET, horario_civil_de_envio

def rand_id(n=6):
    return "".join(random.choices(string.ascii_lowercase + string.digits, k=n))


def write_ipc_task(data):
    IPC_TASKS_DIR.mkdir(parents=True, exist_ok=True)
    filename = f"{int(time.time() * 1000)}-{rand_id()}.json"
    filepath = IPC_TASKS_DIR / filename
    tmp = Path(str(filepath) + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2))
    tmp.rename(filepath)
    time.sleep(0.05)


def main():
    if len(sys.argv) < 2:
        print("Uso: send_retornos_batch.py 'indices|todos|nenhum'", file=sys.stderr)
        sys.exit(1)

    selecao = sys.argv[1].strip().lower()

    if not PENDING_FILE.exists():
        print("Erro: pending_retorno.json não encontrado.", file=sys.stderr)
        sys.exit(1)

    pending = json.loads(PENDING_FILE.read_text())
    candidatos = pending["candidatos"]
    data_dia = pending["data"]
    chat_jid = os.environ.get("NANOCLAW_CHAT_JID", "")
    group_folder = os.environ.get("NANOCLAW_GROUP_FOLDER", "whatsapp_marina")

    # Gate de janela: a lista precisa ser de hoje (o cron diário sobrescreve
    # o pending. Se Marina responder no dia seguinte, descarta).
    date_captured = pending.get("date_captured")
    today_str = date.today().strftime("%Y-%m-%d")
    if date_captured and date_captured != today_str:
        print(
            f"⚠️ Lista de retorno de *{data_dia}* expirou (hoje é "
            f"{date.today().strftime('%d/%m/%Y')}). Aguarde a próxima captura."
        )
        return

    if selecao == "nenhum":
        PENDING_FILE.unlink()
        print("Nenhum envio solicitado.")
        return

    if selecao == "todos":
        selecionados = candidatos
    else:
        try:
            indices = [int(x.strip()) - 1 for x in selecao.replace(",", " ").split()]
            selecionados = [candidatos[i] for i in indices if 0 <= i < len(candidatos)]
        except (ValueError, IndexError) as e:
            print(f"Erro ao interpretar seleção '{selecao}': {e}", file=sys.stderr)
            sys.exit(1)

    com_tel = [p for p in selecionados if p.get("telefone")]
    sem_tel = [p for p in selecionados if not p.get("telefone")]

    if not com_tel:
        PENDING_FILE.unlink()
        print("Nenhum paciente selecionado tem telefone cadastrado.")
        if sem_tel:
            print(f"Sem telefone: {', '.join(p['nome'] for p in sem_tel)}")
        return

    now_local = datetime.now(TZ_OFFSET)
    base_time = horario_civil_de_envio(now_local)
    accumulated = timedelta(0)
    agendados = []

    for i, paciente in enumerate(com_tel):
        if i > 0:
            accumulated += timedelta(seconds=random.randint(60, 180))

        send_at = base_time + accumulated
        send_at_str = send_at.strftime("%Y-%m-%dT%H:%M:%S")  # local, sem Z

        script = (
            f'python3 /workspace/group/scripts/send_retorno.py '
            f'"{paciente["nome"]}" "{paciente["telefone"]}"'
        )

        write_ipc_task({
            "type": "schedule_task",
            "taskId": f"retorno-{int(time.time() * 1000)}-{rand_id()}",
            "prompt": "<internal>Retorno anual agendado enviado.</internal>",
            "script": script,
            "schedule_type": "once",
            "schedule_value": send_at_str,
            "context_mode": "isolated",
            "targetJid": chat_jid,
            "createdBy": group_folder,
            "timestamp": datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%S.000Z"),
        })

        agendados.append((paciente["nome"], send_at.strftime("%d/%m %H:%M")))

    PENDING_FILE.unlink()

    lines = [f"✅ *{len(agendados)}* mensagem(ns) de retorno agendada(s) — {data_dia}:"]
    for nome, quando in agendados:
        lines.append(f"• {nome} — {quando}")
    if sem_tel:
        lines.append(f"\n⚠️ Sem telefone (não enviado): {', '.join(p['nome'] for p in sem_tel)}")

    print("\n".join(lines))


main()
