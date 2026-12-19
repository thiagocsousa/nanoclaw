#!/usr/bin/env python3
"""Manda a orientação PÓS-operatória na noite da cirurgia. Texto fixo da médica.

⛔ O TEXTO NÃO NASCE AQUI: vem de `textos_pos_op.py`, que é o PDF da Dra.
Marina. Nenhum modelo gera conteúdo neste caminho — é o que torna este script
elegível a falar com paciente (`origin` na allowlist de `src/ipc.ts`).

QUANDO: na NOITE da cirurgia, decidido pelo Thiago em 11/12/2026. O gatilho é
`status == FINALIZADO` num evento com procedimento de CIRURGIA, no dia.

⚠️ A CRON RODA MAIS DE UMA VEZ À NOITE, de propósito. `FINALIZADO` é marcado
quando alguém tem tempo de marcar, e se às 19h o prontuário ainda não fechou o
paciente não receberia nada. Duas passadas pegam o atraso típico, e o marcador
por evento garante que a segunda não duplique.

⚠️ E SE ESCORREGAR PARA O DIA SEGUINTE, o texto continua correto: ele fala em
"primeiras horas ou dias", nunca em "hoje". Ver o aviso em `textos_pos_op.py`.

⛔ METADE DOS OPERADOS FICA DE FORA HOJE. Só a catarata tem texto
pós-operatório. PRK e LASIK não têm, e não se adaptam a partir dele — PRK dói
nos primeiros dias e cicatriza epitélio, a catarata não. O script RECUSA e
avisa a clínica, em vez de mandar o texto parecido.

As guardas são as mesmas do pré-operatório, pelos mesmos motivos: marcador por
evento ANTES do envio, cadastro inativo fora, sem telefone fora e no relatório,
teto diário que não manda NADA acima do limite, e traceback para o grupo.

⛔ MODO SECO É O PADRÃO. Só envia com `--enviar`.

Uso:
    python3 cirurgia_pos_op.py             # modo seco
    python3 cirurgia_pos_op.py --enviar    # envia de verdade
    python3 cirurgia_pos_op.py --semear    # marca tudo como visto, sem enviar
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
import textos_pos_op

GRUPO = Path("/workspace/group")
ESTADO = GRUPO / "cirurgia_pos_op_estado.json"
IPC_MESSAGES_DIR = Path("/workspace/ipc/messages")
IPC_TASKS_DIR = Path("/workspace/ipc/tasks")
CHAT_JID = "120363287717747603@g.us"   # grupo Atendimento Dra Marina

# America/Fortaleza. Mesmo valor de `janela_envio.py`, não importado: o
# container monta só a pasta do próprio grupo.
TZ_OFFSET = timezone(timedelta(hours=-3))

# ⛔ ESCALONAMENTO (pedido do Thiago, 11/12/2026). As mensagens NÃO saem deste
# script: ele agenda uma task `once` por paciente, com este intervalo entre
# elas. Tudo saindo no mesmo segundo tem cara de disparo em massa, que é o que
# faz a Meta bloquear o número.
#
# ⚠️ E NÃO DÁ PARA RESOLVER COM `sleep` AQUI: o pré-check do agent-runner mata
# o container em 180 s, então duas esperas já estourariam. Por isso a task
# agendada, que é o mesmo mecanismo de `send_retornos_batch.py`.
INTERVALO_MIN, INTERVALO_MAX = 60, 180

ORIGIN = "send_pos_op"          # tem de estar em DM_ALLOWED_ORIGINS
GROUP_FOLDER = "whatsapp_atendimento-dra-marina"

# ⛔ O PRAZO É POR CIRURGIA, e mora em `textos_pos_op.ATRASO_POR_CIRURGIA`.
# Catarata e LASIK saem no DIA (texto de primeira noite); o PRK sai em D+3,
# quando a visão piora e o paciente se assusta (Thiago, 19/12/2026).
#
# ⚠️ O prazo e o texto andam juntos. "Nesta noite" chegando no terceiro dia,
# ou "já se passaram alguns dias" na primeira noite, é a mesma mentira.
#
# ⚠️ O CUSTO CONHECIDO: `FINALIZADO` é marcado quando a secretária fecha o
# prontuário. Se o prazo da cirurgia passar sem o status estar lá, o envio
# não acontece — e o script RELATA, uma vez só, em vez de silenciar.
DIAS_TRAS = 7                    # alcance da consulta à agenda
TETO_DIARIO = int(os.environ.get("POS_OP_TETO_DIARIO", "6"))
# ⚠️ Noite, não dia: a mensagem é para ler depois de chegar em casa.
HORA_MIN, HORA_MAX = 17, 23

# ⛔ SÓ FINALIZADO. AGENDADO é cirurgia que ainda não aconteceu, e CANCELADO
# é a que não vai acontecer — mandar pós-operatório para qualquer um dos dois
# é o erro que mais assusta paciente.
STATUS_VALIDOS = {cnn.STATUS_COMPARECEU}
PREFIXO_CIRURGIA = "CIRURGIA"

# ⛔ QUAIS CIRURGIAS ESTÃO LIBERADAS A ENVIAR. É diferente de ter texto.
#
# `textos_pos_op.POR_CIRURGIA` diz o que EXISTE; esta lista diz o que foi
# AUTORIZADO. A catarata tem texto conferido e NÃO está aqui: em 11/12/2026 o
# Thiago liberou só o LASIK, para começar por um procedimento de cada vez.
#
# Separar as duas coisas importa porque a alternativa seria apagar o texto
# para "desligar" o envio — e aí a liberação futura dependeria de alguém
# reescrever um texto que já estava pronto e revisado.
#
# ✅ AS TRÊS LIBERADAS em 19/12/2026, depois de o Thiago revisar os seis
# textos. Até então só a LASIK saía: a catarata tinha texto e estava
# desligada, e o PRK nem texto tinha.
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

    evs = cnn.agenda((hoje - timedelta(days=DIAS_TRAS)).isoformat(),
                     hoje.isoformat())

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
        desde = (hoje - dcir).days
        if desde < 0:
            continue   # cirurgia no futuro não tem pós-operatório
        item = {"id": eid, "data": dcir, "desde": desde, "cirurgias": nomes,
                "id_paciente": ev.get("idPaciente"),
                # ⚠️ O 9º dígito NÃO é adivinhado: quem resolve JID é o core.
                "telefone": ev.get("telefoneCelularPaciente") or ""}
        # ⛔ Sem template é RECUSA RUIDOSA, e vem antes da janela: a LASIK tem
        # de aparecer no relatório mesmo faltando 30 dias.
        # Sem texto OU não liberada: nos dois casos ninguém recebe, e a
        # distinção aparece no relatório para não confundir "falta escrever"
        # com "falta liberar".
        if not any(n.upper() in CIRURGIAS_HABILITADAS
                   and textos_pos_op.POR_CIRURGIA.get(n.upper())
                   for n in nomes):
            item["motivo"] = ("não liberada"
                              if any(textos_pos_op.POR_CIRURGIA.get(n.upper())
                                     for n in nomes)
                              else "sem texto")
            sem_texto.append(item)
            continue
        alvo = textos_pos_op.atraso(
            next((n for n in nomes
                  if n.upper() in CIRURGIAS_HABILITADAS), ""))
        if alvo is None:
            alvo = 0
        item["alvo"] = alvo
        if desde < alvo:
            # ⛔ AINDA NÃO É A HORA, e isto NÃO é problema — não entra em
            # relatório nenhum. Sem este ramo, um PRK finalizado hoje
            # apareceria três noites seguidas como "não enviado" antes mesmo
            # de chegar o dia dele, que é exatamente a repetição que o Thiago
            # viu em 16, 17 e 18/12.
            continue
        if desde > alvo:
            # Passou da hora: relata UMA vez e marca, para não repetir.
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

    print("PÓS-OPERATÓRIO — %s" % ("ENVIO REAL" if enviar else "modo seco"))
    print("  prazo por cirurgia: %s" % textos_pos_op.ATRASO_POR_CIRURGIA)
    print("  já enviadas (estado): %d" % ja)
    print()
    print("  ENVIARIA AGORA (%d):" % len(candidatos))
    for c in candidatos:
        print("    %s  h\u00e1 %d dia(s)  %s" % (c["data"], c["desde"],
                                           " + ".join(c["cirurgias"])))
    if not candidatos:
        print("    nenhuma")
    if longe:
        print("  ⚠️  PASSOU DO PRAZO, não recebem (%d):" % len(longe))
        for c in longe:
            print("    %s  há %2d dia(s)  %s" % (c["data"], c["desde"],
                                                 " + ".join(c["cirurgias"])))
    if sem_texto:
        print()
        print("  ⛔ NINGUÉM RECEBE (%d):" % len(sem_texto))
        for c in sem_texto:
            print("    %s  %-22s  %s" % (c["data"], " + ".join(c["cirurgias"]),
                                         c.get("motivo", "?")))
    if sem_tel:
        print()
        print("  ⚠️  SEM TELEFONE NO CADASTRO (%d):" % len(sem_tel))
        for c in sem_tel:
            print("    %s  %s" % (c["data"], " + ".join(c["cirurgias"])))

    # ⛔ Avisa a clínica de quem NÃO vai receber. É o caso em que alguém
    # precisa agir à mão, e silêncio aqui vira paciente sem orientação.
    # ⛔ MARCA QUEM PERDEU A HORA. Sem isto o mesmo aviso sai toda noite,
    # para sempre: foi o que aconteceu com a catarata de 16/12, repetida em
    # 16, 17 e 18. Alarme que repete vira alarme ignorado — o mesmo caminho
    # do `sla_monitor`, 752 avisos e 3 respostas.
    if enviar:
        for c in longe + sem_texto + sem_tel:
            estado[c["id"]] = {
                "data": c["data"].isoformat(),
                "cirurgia": " + ".join(c["cirurgias"]),
                "nao_enviado": c.get("motivo", "fora do prazo"),
                "em": agora.isoformat(timespec="seconds"),
            }
        if longe or sem_texto or sem_tel:
            grava_estado(estado)

    if enviar and (sem_texto or sem_tel or longe):
        linhas = ["⚠️ Pós-operatório NÃO enviado (aviso único):"]
        for c in longe:
            linhas.append("• %s — %s (prazo D+%d já passou, há %d dias)"
                          % (c["data"].strftime("%d/%m"),
                             " + ".join(c["cirurgias"]),
                             c.get("alvo", 0), c["desde"]))
        for c in sem_texto:
            linhas.append("• %s — %s (%s)"
                          % (c["data"].strftime("%d/%m"),
                             " + ".join(c["cirurgias"]),
                             c.get("motivo", "?")))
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
        avisa_grupo("⚠️ Pós-operatório: %d cirurgias elegíveis hoje, acima do "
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
    for i, c in enumerate(candidatos):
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
                    and textos_pos_op.POR_CIRURGIA.get(n.upper()))

        if agendados:
            acumulado += timedelta(
                seconds=random.randint(INTERVALO_MIN, INTERVALO_MAX))
        quando = now_local + acumulado
        # ⛔ Não empurra para fora da janela da noite. Melhor não mandar do que
        # mandar orientação cirúrgica de madrugada.
        if quando.hour >= HORA_MAX:
            print("  ⚠️  %s ficaria para depois das %dh — não agendado."
                  % (c["data"], HORA_MAX))
            continue

        # ⛔ MARCADOR ANTES DE AGENDAR. Se o IPC estourar depois disto, o
        # paciente fica sem a mensagem — e é o lado certo de errar: a outra
        # ordem manda orientação cirúrgica duas vezes.
        estado[c["id"]] = {"data": c["data"].isoformat(), "cirurgia": alvo,
                           "agendado_para": quando.strftime("%Y-%m-%dT%H:%M:%S"),
                           "em": agora.isoformat(timespec="seconds")}
        grava_estado(estado)
        escreve_task({
            "type": "schedule_task",
            "taskId": "posop-%d-%s" % (int(time.time() * 1000), rand_id()),
            "prompt": "<internal>Orientação pós-operatória agendada.</internal>",
            "script": ('python3 /workspace/group/scripts/send_pos_op.py '
                       '"%s" "%s" "%s"' % (nome, c["telefone"], alvo)),
            "schedule_type": "once",
            # ⚠️ Hora LOCAL, sem Z. É o contrato do `once` (ver `src/ipc.ts`):
            # mandar UTC aqui já fez seis pipelines dispararem em segundos.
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
        avisa_grupo("❌ cirurgia_pos_op.py quebrou:\n```\n%s\n```" % tb[-1200:])
    except Exception:
        pass
    print(json.dumps({"wakeAgent": False, "data": {"error": str(e)}}))
