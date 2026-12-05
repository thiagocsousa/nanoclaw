#!/usr/bin/env python3
"""Lista, UMA vez por dia, quem foi atendido e pode receber pedido de avaliação.

A seleção continua sendo da Marina: ela responde os números, e só quem ela
escolher recebe. Isso é decisão do Thiago em 05/12/2026, contra a alternativa
de enviar a todos — em 44 respostas ela NUNCA disse "todos" e disse "Nenhum"
duas vezes. Pedir avaliação no Google a paciente que saiu insatisfeito é
exatamente o que essa escolha a dedo evita.

⛔ O QUE ESTAVA ERRADO, e era de construção. Até 05/12/2026 isto rodava SEIS
vezes por dia (10, 12, 14, 16, 18, 19h), e cada run:
  - sobrescrevia o `pending_avaliacao.json` do run anterior;
  - valia 2h (gate `hour_captured` no `send_avaliacoes_batch.py`);
  - marcava os pacientes como "apresentados" no `avaliacao_seen.json`, então
    quem saía numa lista não respondida **não voltava** na seguinte.
Juntando os três: responder a lista das 14h depois das 16h era tarde, e os
pacientes daquela lista estavam perdidos para sempre. Resultado medido: 44
envios entre maio e outubro/2026 e ZERO depois — a última resposta da Marina
foi 06/11.

Agora: um run no fim do expediente, a lista vale até o run do dia seguinte, e
se ela morrer sem resposta chega um aviso. Silêncio deixa de parecer sucesso.

⚠️ UM CASO SEGUE SEM EXPLICAÇÃO: em 06/11/2026 às 13:06 a Marina respondeu "2"
seis minutos depois da lista — dentro da janela, com o pending no lugar — e
nada aconteceu, nem envio nem resposta do bot. Os logs de container daquele mês
já rotacionaram. Enquanto a causa não aparecer, o aviso de lista não respondida
é o que torna uma repetição visível.

A LISTA É POSTADA POR ESTE SCRIPT, não pelo agente (`wakeAgent:false`). O
agente entra só na resposta dela. Uma lista é dado conferível; deixar o modelo
reescrevê-la a cada dia é dar a ele a chance de trocar um número.
"""

import json
import os
import random
import re
import string
import sys
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
import cnn

TZ_OFFSET = timezone(timedelta(hours=-3))  # America/Fortaleza

GROUP = Path("/workspace/group")
PENDING_FILE = GROUP / "pending_avaliacao.json"
SEEN_FILE = GROUP / "avaliacao_seen.json"
IPC_MESSAGES_DIR = Path("/workspace/ipc/messages")


def clean_phone(raw: str) -> str | None:
    """Garante o 55 e tira lixo. NÃO mexe no 9º dígito.

    ⛔ Até 05/12/2026 isto tirava o 9 de números de 13 dígitos, e este script
    RODOU 44 vezes em produção com esse corte — ao contrário do caso irmão no
    retorno anual, que quase não rodava. O `lembrete_coletar.py`, que entrega
    todo dia, se recusa a adivinhar o 9º dígito e diz por quê no docstring: o
    `onWhatsApp` do core resolve 13 vs 12 dígitos consultando o servidor, e só
    acerta se receber o número como está no cadastro. Não reintroduza.
    """
    if not raw:
        return None
    digits = re.sub(r"\D", "", raw)
    if not digits:
        return None
    if not digits.startswith("55"):
        digits = "55" + digits
    if len(digits) < 12:  # 55 + DDD(2) + 8 mínimos
        return None
    return digits


def rand_id(n=6):
    return "".join(random.choices(string.ascii_lowercase + string.digits, k=n))


def avisa_grupo(texto, chat_jid, group_folder):
    if not chat_jid:
        return
    IPC_MESSAGES_DIR.mkdir(parents=True, exist_ok=True)
    fp = IPC_MESSAGES_DIR / ("%d-%s.json" % (int(time.time() * 1000), rand_id()))
    tmp = Path(str(fp) + ".tmp")
    tmp.write_text(json.dumps({
        "type": "message",
        "chatJid": chat_jid,
        "text": texto,
        "groupFolder": group_folder,
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
    }, ensure_ascii=False, indent=2))
    tmp.rename(fp)


def cobra_lista_abandonada(chat_jid, group_folder):
    """Avisa que a lista anterior vai ser substituída sem ter sido respondida.

    ⛔ É a peça que faltava. O pipeline passou 5 meses sem enviar nada e a
    única pista era um relatório diário que continuava chegando — o estado
    "ninguém respondeu" era indistinguível do estado "não havia ninguém".
    """
    try:
        velho = json.loads(PENDING_FILE.read_text(encoding="utf-8"))
    except Exception:
        return
    nomes = [c.get("nome", "?") for c in velho.get("consultas", [])]
    if not nomes:
        return
    avisa_grupo(
        "⚠️ A lista de avaliação de *%s* não foi respondida e vai ser "
        "substituída agora — %d paciente(s) não receberão:\n%s\n\n"
        "_Se quiser que eu envie, responda a lista no mesmo dia._"
        % (velho.get("data", "?"), len(nomes),
           "\n".join("• " + n for n in nomes)),
        chat_jid, group_folder)


def coleta(hoje_str):
    """As consultas atendidas hoje, já filtradas e deduplicadas por paciente."""
    eventos = cnn.agenda(hoje_str, hoje_str)
    atendidos = [e for e in eventos if cnn.compareceu(e) and e.get("idPaciente")]

    consultas, vistos = [], set()
    for ev in atendidos:
        pid = ev["idPaciente"]
        if pid in vistos:
            continue
        # ⚠️ Só CONSULTA e afins pedem avaliação. O filtro era por NOME do
        # procedimento ("solicita"/"exame" fora); agora é pelo tipo de consulta,
        # que é campo próprio — e a mesma allowlist que decide o lembrete.
        if ev.get("idTipoConsulta") not in cnn.TIPOS_DE_CONSULTA:
            continue
        cadastro = cnn.paciente(pid)
        nome = (cadastro.get("nome") or "").strip()
        if not nome:
            continue
        vistos.add(pid)
        contato = cadastro.get("contato") or {}
        consultas.append({
            "nome": nome,
            "patient_id": pid,
            "telefone": clean_phone(
                ev.get("telefoneCelularPaciente")
                or contato.get("telefoneCelular") or ""),
            "procedimento": cnn.NOME_DO_TIPO.get(
                ev.get("idTipoConsulta"), "Consulta"),
        })
    return consultas


def run():
    seco = "--dry-run" in sys.argv
    now_local = datetime.now(TZ_OFFSET)
    hoje_str = now_local.date().strftime("%Y-%m-%d")
    hoje_display = now_local.date().strftime("%d/%m/%Y")

    chat_jid = os.environ.get("NANOCLAW_CHAT_JID", "")
    group_folder = os.environ.get("NANOCLAW_GROUP_FOLDER", "whatsapp_marina")

    if "--debug" in sys.argv:
        for e in sorted(cnn.agenda(hoje_str, hoje_str),
                        key=lambda x: x.get("horaInicio") or ""):
            print("  %s | status=%r | tipo=%r | paciente=%s" % (
                e.get("horaInicio"), e.get("status"),
                cnn.NOME_DO_TIPO.get(e.get("idTipoConsulta")),
                e.get("idPaciente")))
        return

    # Exactly-once por dia: a task rodando duas vezes não apresenta duas vezes
    # (é o que o SEEN_FILE sempre fez; com um run por dia ele vira só isso).
    seen = {}
    try:
        seen = json.loads(SEEN_FILE.read_text(encoding="utf-8"))
    except Exception:
        pass
    if seen.get("date") != hoje_str:
        seen = {"date": hoje_str, "patient_ids": []}
    ja_vistos = set(seen["patient_ids"])

    consultas = [c for c in coleta(hoje_str) if c["patient_id"] not in ja_vistos]

    if seco:
        print("AVALIAÇÃO — atendidos em %s" % hoje_str)
        print("  na lista: %d" % len(consultas))
        for c in consultas:
            print("    - %s | %s | %s" % (
                c["nome"], c["telefone"] or "SEM TELEFONE", c["procedimento"]))
        if PENDING_FILE.exists():
            print("  (há pending anterior não respondido)")
        return

    if not consultas:
        print(json.dumps({"wakeAgent": False, "data": {
            "message": "Nenhuma consulta nova atendida para avaliação."}},
            ensure_ascii=False))
        return

    # Cobra a lista de ontem ANTES de sobrescrever — depois do unlink não há
    # mais como saber quem ficou de fora.
    cobra_lista_abandonada(chat_jid, group_folder)

    seen["patient_ids"] = list(ja_vistos | {c["patient_id"] for c in consultas})
    SEEN_FILE.write_text(json.dumps(seen, ensure_ascii=False, indent=2))

    PENDING_FILE.write_text(json.dumps({
        "data": hoje_display,
        "date_captured": hoje_str,
        "timestamp": time.time(),
        "consultas": consultas,
    }, ensure_ascii=False, indent=2))

    linhas = ["*Consultas atendidas (%s):*" % hoje_display]
    for i, c in enumerate(consultas, start=1):
        marca = "" if c["telefone"] else "  ⚠️ _sem telefone_"
        linhas.append("%d. %s — %s%s" % (i, c["nome"], c["procedimento"], marca))
    linhas.append("")
    linhas.append("Quais pacientes devem receber a mensagem de avaliação? "
                  "Responda com os números (ex: *1, 3*), *todos* ou *nenhum*.")
    avisa_grupo("\n".join(linhas), chat_jid, group_folder)

    print(json.dumps({"wakeAgent": False, "data": {
        "apresentados": len(consultas), "dia": hoje_str}}, ensure_ascii=False))


try:
    run()
except Exception as e:
    import traceback
    tb = traceback.format_exc()
    try:
        avisa_grupo("⚠️ *Coletor de avaliação falhou* hoje.\n\n```%s```" % tb[-800:],
                    os.environ.get("NANOCLAW_CHAT_JID", ""),
                    os.environ.get("NANOCLAW_GROUP_FOLDER", "whatsapp_marina"))
    except Exception:
        pass
    print(json.dumps({"wakeAgent": False,
                      "data": {"error": str(e), "traceback": tb}}))
