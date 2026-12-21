#!/usr/bin/env python3
"""Manda a orientação pré-operatória. UMA por cirurgia, texto fixo da médica.

⛔ O TEXTO NÃO NASCE AQUI: vem de `textos_pre_op.py`, que é o PDF da Dra.
Marina. Nenhum modelo gera conteúdo neste caminho — é o que torna este script
elegível a falar com paciente (`origin` na allowlist de `src/ipc.ts`).

QUANDO: D-2, e na DETECÇÃO se a cirurgia já estiver mais perto que isso.
Medido em 11/12/2026 sobre um ano de agenda: 9 das 17 cirurgias foram marcadas
com 2+ dias de antecedência e 4 na mesma semana em que aconteceram. Prazo fixo
sozinho deixaria quase metade sem mensagem, por isso existe o "ou na detecção".

⛔ LASIK NÃO TEM TEXTO e o script RECLAMA em vez de pular calado. O documento
refrativo dela é "Técnica PRK"; mandar PRK para paciente de LASIK seria pior
que não mandar nada. Há LASIK na agenda — isto vai acontecer.

As guardas, todas copiadas do que já roda (`retorno_anual.py`):
  - marcador por EVENTO, gravado ANTES do envio: rodar duas vezes não duplica,
    e se o envio estourar no meio ninguém recebe duas vezes;
  - `ativo is False` no cadastro fica de fora;
  - sem telefone fica de fora, e aparece no relatório;
  - `TETO_DIARIO`: acima dele não manda NADA e grita — volume alto aqui
    significa que a detecção quebrou, não que a clínica explodiu de cirurgias;
  - horário civil: recusa fora de 08–20h, porque orientação cirúrgica chegando
    3h da manhã assusta;
  - estourou, manda o traceback para o grupo em vez de morrer calado.

⛔ MODO SECO É O PADRÃO. Só envia com `--enviar`. A cron usa `--enviar`;
qualquer execução à mão mostra o que faria e para.

Uso:
    python3 cirurgia_pre_op.py             # modo seco
    python3 cirurgia_pre_op.py --enviar    # envia de verdade
    python3 cirurgia_pre_op.py --semear    # marca tudo como visto, sem enviar
"""
import json
import os
import random
import string
import sys
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import cnn
import textos_pre_op

GRUPO = Path("/workspace/group")
ESTADO = GRUPO / "cirurgia_pre_op_estado.json"
IPC_MESSAGES_DIR = Path("/workspace/ipc/messages")
IPC_TASKS_DIR = Path("/workspace/ipc/tasks")
CHAT_JID = "120363287717747603@g.us"   # grupo Atendimento Dra Marina
TZ_OFFSET = timezone(timedelta(hours=-3))   # America/Fortaleza

# ⛔ ESCALONAMENTO (regra do Thiago, 11/12/2026: vale para TODOS os pipelines).
# Este script nasceu enviando em laço, no mesmo segundo — cara de disparo em
# massa, que é o que faz a Meta bloquear o número. Foi o único furo que a
# auditoria daquele dia encontrou, e era meu.
#
# ⚠️ `sleep` não resolve: o pré-check do agent-runner mata o container em
# 180 s. Por isso agenda task `once`, igual ao `send_retornos_batch.py`.
INTERVALO_MIN, INTERVALO_MAX = 60, 180

ORIGIN = "send_pre_op"          # tem de estar em DM_ALLOWED_ORIGINS
GROUP_FOLDER = "whatsapp_atendimento-dra-marina"

# ⛔ VÉSPERA, 19:30 (Thiago, 19/12/2026). Era D-2; mudou porque o texto da
# catarata agora abre com "Amanhã é o dia da sua cirurgia" — em D-2 ele
# mentiria na primeira linha e o paciente se programaria para o dia errado.
#
# ⚠️ O PRK vai junto. O texto dele não cita dia, então D-1 não o quebra, mas
# perde um dia de antecedência para combinar acompanhante. Se isso incomodar,
# a saída é um prazo por cirurgia, não alargar os dois.
D_MENOS = 1
DIAS_FRENTE = 120                # alcance da consulta à agenda
TETO_DIARIO = int(os.environ.get("PRE_OP_TETO_DIARIO", "6"))
# ⚠️ Até 21h, não 20h. A cron dispara 19:30 e o escalonamento soma de 60 a
# 180 s por paciente: com o teto antigo, o terceiro da fila cairia fora da
# janela e NÃO seria agendado, calado. Orientação de véspera às 20:05 é
# aceitável; às 23h não seria.
HORA_MIN, HORA_MAX = 8, 21

# Status em que a cirurgia ainda vai acontecer. FINALIZADO e CANCELADO ficam
# de fora: um já passou, o outro não vai ter.
STATUS_VALIDOS = {"AGENDADO", "CONFIRMADO_PACIENTE", "PRE_ATENDIMENTO"}
PREFIXO_CIRURGIA = "CIRURGIA"

# ⛔ QUAIS CIRURGIAS ESTÃO LIBERADAS A ENVIAR. É diferente de ter texto:
# `textos_pre_op.POR_CIRURGIA` diz o que EXISTE, esta lista diz o que foi
# AUTORIZADO. Mesma separação do pós-operatório, e pelo mesmo motivo —
# desligar uma cirurgia não pode exigir apagar um texto já conferido.
#
# ⚠️ A LASIK entrou em 21/12/2026. Ficou de fora por dois dias por um erro
# meu: o Thiago mandou o texto de pré-LASIK em 19/12, eu o coloquei em
# `textos_pre_op.POR_CIRURGIA` e esqueci de habilitar aqui. Ter texto não é
# estar liberado — é exatamente a separação que este comentário descreve, e
# ela me pegou. LASIK de 22/01 teria passado em silêncio.
CIRURGIAS_HABILITADAS = {"CIRURGIA CATARATA", "CIRURGIA LASIK",
                         "CIRURGIA PRK"}


def le_estado():
    try:
        return json.loads(ESTADO.read_text(encoding="utf-8"))
    except Exception:
        return {}


def grava_estado(d):
    tmp = Path(str(ESTADO) + ".tmp")
    tmp.write_text(json.dumps(d, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(ESTADO)


def cirurgias_do_evento(ev):
    return [(p.get("nome") or "").strip()
            for p in (ev.get("procedimentos") or [])
            if (p.get("nome") or "").strip().upper().startswith(PREFIXO_CIRURGIA)]


def rand_id(n=6):
    return "".join(random.choices(string.ascii_lowercase + string.digits, k=n))


def escreve_task(dados):
    IPC_TASKS_DIR.mkdir(parents=True, exist_ok=True)
    fp = IPC_TASKS_DIR / ("%d-%s.json" % (int(time.time() * 1000), rand_id()))
    tmp = Path(str(fp) + ".tmp")
    tmp.write_text(json.dumps(dados, ensure_ascii=False, indent=2),
                   encoding="utf-8")
    tmp.rename(fp)
    time.sleep(0.05)


def avisa_grupo(texto):
    """Recado para o GRUPO da clínica — nunca para paciente.

    ⛔ `chatJid` É OBRIGATÓRIO e a falta dele é SILENCIOSA: o laço de
    `src/ipc.ts` só trata quando `data.chatJid && data.text`, e sem isso o
    arquivo cai no `fs.unlinkSync` incondicional — apagado sem enviar e sem
    log. Esta função nasceu sem `chatJid` em 11/12/2026 e nunca chegou a ser
    exercitada; se uma cirurgia sem texto tivesse aparecido, o aviso de que
    um paciente ficou sem orientação teria sumido calado.
    """
    IPC_MESSAGES_DIR.mkdir(parents=True, exist_ok=True)
    fp = IPC_MESSAGES_DIR / ("%d-%s.json" % (int(time.time() * 1000), rand_id()))
    tmp = Path(str(fp) + ".tmp")
    tmp.write_text(json.dumps({
        "type": "message", "origin": ORIGIN, "groupFolder": GROUP_FOLDER,
        "chatJid": CHAT_JID,   # o grupo; ver o ⛔ acima
        "text": texto,
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.rename(fp)


def main():
    enviar = "--enviar" in sys.argv
    semear = "--semear" in sys.argv
    estado = le_estado()
    hoje = date.today()
    agora = datetime.now()

    evs = cnn.agenda(hoje.isoformat(),
                     (hoje + timedelta(days=DIAS_FRENTE)).isoformat())

    candidatos, sem_texto, sem_tel, inativos, longe, ja = [], [], [], [], [], 0
    for ev in evs:
        nomes = cirurgias_do_evento(ev)
        if not nomes or ev.get("status") not in STATUS_VALIDOS:
            continue
        eid = str(ev.get("id"))
        if eid in estado:
            ja += 1
            continue
        try:
            dcir = date.fromisoformat((ev.get("data") or "")[:10])
        except Exception:
            continue
        faltam = (dcir - hoje).days
        if faltam < 0:
            continue
        item = {"id": eid, "data": dcir, "faltam": faltam, "cirurgias": nomes,
                "id_paciente": ev.get("idPaciente"),
                # ⚠️ O 9º dígito NÃO é adivinhado: quem resolve JID é o core.
                "telefone": ev.get("telefoneCelularPaciente") or ""}
        # ⛔ Sem template é RECUSA RUIDOSA, e vem antes da janela: a LASIK tem
        # de aparecer no relatório mesmo faltando 30 dias.
        # Sem texto OU não liberada: ninguém recebe, e o relatório distingue
        # "falta escrever" de "falta liberar".
        if not any(n.upper() in CIRURGIAS_HABILITADAS
                   and textos_pre_op.POR_CIRURGIA.get(n.upper())
                   for n in nomes):
            item["motivo"] = ("não liberada"
                              if any(textos_pre_op.POR_CIRURGIA.get(n.upper())
                                     for n in nomes)
                              else "sem texto")
            sem_texto.append(item)
            continue
        if faltam > D_MENOS:
            longe.append(item)
            continue
        if not item["telefone"]:
            sem_tel.append(item)
            continue
        candidatos.append(item)

    if semear:
        for ev in evs:
            if cirurgias_do_evento(ev):
                estado[str(ev.get("id"))] = {
                    "data": ev.get("data"), "semeado": True,
                    "visto_em": agora.isoformat(timespec="seconds")}
        grava_estado(estado)
        print("SEMEADO, nada enviado.")
        print(json.dumps({"wakeAgent": False}))
        return

    print("PRÉ-OPERATÓRIO — %s" % ("ENVIO REAL" if enviar else "modo seco"))
    print("  manda na véspera (faltando %d dia ou menos)" % D_MENOS)
    print("  já enviadas (estado): %d" % ja)
    print()
    print("  ENVIARIA AGORA (%d):" % len(candidatos))
    for c in candidatos:
        print("    %s  faltam %d  %s" % (c["data"], c["faltam"],
                                         " + ".join(c["cirurgias"])))
    if not candidatos:
        print("    nenhuma")
    if longe:
        print("  ainda longe, entram depois (%d):" % len(longe))
        for c in longe:
            print("    %s  faltam %2d  %s" % (c["data"], c["faltam"],
                                              " + ".join(c["cirurgias"])))
    if sem_texto:
        print()
        print("  ⛔ SEM TEXTO PARA ESTA CIRURGIA (%d) — ninguém recebe:" % len(sem_texto))
        for c in sem_texto:
            print("    %s  faltam %2d  %s" % (c["data"], c["faltam"],
                                              " + ".join(c["cirurgias"])))
    if sem_tel:
        print()
        print("  ⚠️  SEM TELEFONE NO CADASTRO (%d):" % len(sem_tel))
        for c in sem_tel:
            print("    %s  %s" % (c["data"], " + ".join(c["cirurgias"])))

    # ⛔ Avisa a clínica de quem NÃO vai receber. É o caso em que alguém
    # precisa agir à mão, e silêncio aqui vira paciente sem orientação.
    if enviar and (sem_texto or sem_tel):
        linhas = ["⚠️ Pré-operatório NÃO enviado:"]
        for c in sem_texto:
            linhas.append("• %s — %s (%s)"
                          % (c["data"].strftime("%d/%m"),
                             " + ".join(c["cirurgias"]), c.get("motivo", "?")))
        for c in sem_tel:
            linhas.append("• %s — %s (sem telefone no cadastro)"
                          % (c["data"].strftime("%d/%m"), " + ".join(c["cirurgias"])))
        linhas.append("Esses pacientes precisam ser orientados à mão.")
        avisa_grupo("\n".join(linhas))

    if not enviar:
        print()
        print("  (modo seco — use --enviar)")
        print(json.dumps({"wakeAgent": False}))
        return

    if len(candidatos) > TETO_DIARIO:
        # Volume alto aqui significa deteccão quebrada, não clínica movimentada.
        avisa_grupo("⚠️ Pré-operatório: %d cirurgias elegíveis hoje, acima do "
                    "teto de %d. NADA foi enviado — confira antes de liberar."
                    % (len(candidatos), TETO_DIARIO))
        print("  ACIMA DO TETO (%d > %d): nada enviado."
              % (len(candidatos), TETO_DIARIO))
        print(json.dumps({"wakeAgent": False}))
        return

    if not (HORA_MIN <= agora.hour < HORA_MAX):
        print("  fora do horário civil (%dh) — nada enviado." % agora.hour)
        print(json.dumps({"wakeAgent": False}))
        return

    now_local = datetime.now(TZ_OFFSET)
    acumulado = timedelta(0)
    agendados = []
    for c in candidatos:
        cad = {}
        try:
            cad = cnn.paciente(c["id_paciente"]) or {}
        except Exception:
            pass
        if cad.get("ativo") is False:
            inativos.append(c)
            continue
        nome = cad.get("nome") or ""
        alvo = next(n for n in c["cirurgias"]
                    if n.upper() in CIRURGIAS_HABILITADAS
                    and textos_pre_op.POR_CIRURGIA.get(n.upper()))

        if agendados:
            acumulado += timedelta(
                seconds=random.randint(INTERVALO_MIN, INTERVALO_MAX))
        quando = now_local + acumulado
        # ⛔ Não empurra para fora da janela civil.
        if quando.hour >= HORA_MAX:
            print("  ⚠️  %s ficaria para depois das %dh — não agendado."
                  % (c["data"], HORA_MAX))
            continue

        # ⛔ MARCADOR ANTES DE AGENDAR. Errar deixando de mandar é melhor que
        # mandar orientação cirúrgica duas vezes.
        estado[c["id"]] = {"data": c["data"].isoformat(), "cirurgia": alvo,
                           "agendado_para": quando.strftime("%Y-%m-%dT%H:%M:%S"),
                           "em": agora.isoformat(timespec="seconds")}
        grava_estado(estado)
        escreve_task({
            "type": "schedule_task",
            "taskId": "preop-%d-%s" % (int(time.time() * 1000), rand_id()),
            "prompt": "<internal>Orientação pré-operatória agendada.</internal>",
            "script": ('python3 /workspace/group/scripts/send_pre_op.py '
                       '"%s" "%s" "%s" "%s"'
                       % (nome, c["telefone"], alvo,
                          c["data"].strftime("%d/%m/%Y"))),
            "schedule_type": "once",
            # ⚠️ Hora LOCAL, sem Z — contrato do `once` em `src/ipc.ts`.
            "schedule_value": quando.strftime("%Y-%m-%dT%H:%M:%S"),
            "context_mode": "isolated",
            "targetJid": CHAT_JID,
            "createdBy": GROUP_FOLDER,
            "timestamp": datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%S.000Z"),
        })
        agendados.append((alvo, quando.strftime("%H:%M:%S")))

    enviados = len(agendados)
    for alvo, h in agendados:
        print("    agendado %s para %s" % (alvo, h))
    print()
    print("  AGENDADOS: %d | inativos: %d" % (enviados, len(inativos)))
    print(json.dumps({"wakeAgent": False}))


try:
    main()
except Exception as e:
    import traceback
    tb = traceback.format_exc()
    try:
        avisa_grupo("❌ cirurgia_pre_op.py quebrou:\n```\n%s\n```" % tb[-1200:])
    except Exception:
        pass
    print(json.dumps({"wakeAgent": False, "data": {"error": str(e)}}))
