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
from datetime import date, datetime, timedelta
from pathlib import Path

import cnn
import textos_pre_op
from nome_paciente import primeiro_nome

GRUPO = Path("/workspace/group")
ESTADO = GRUPO / "cirurgia_pre_op_estado.json"
IPC_MESSAGES_DIR = Path("/workspace/ipc/messages")

ORIGIN = "send_pre_op"          # tem de estar em DM_ALLOWED_ORIGINS
GROUP_FOLDER = "whatsapp_atendimento-dra-marina"

D_MENOS = 2                      # manda quando faltar isto ou menos
DIAS_FRENTE = 120                # alcance da consulta à agenda
TETO_DIARIO = int(os.environ.get("PRE_OP_TETO_DIARIO", "6"))
HORA_MIN, HORA_MAX = 8, 20

# Status em que a cirurgia ainda vai acontecer. FINALIZADO e CANCELADO ficam
# de fora: um já passou, o outro não vai ter.
STATUS_VALIDOS = {"AGENDADO", "CONFIRMADO_PACIENTE", "PRE_ATENDIMENTO"}
PREFIXO_CIRURGIA = "CIRURGIA"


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


def escreve_ipc(jid, msg):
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


def avisa_grupo(texto):
    """Recado para o GRUPO da clínica — nunca para paciente."""
    IPC_MESSAGES_DIR.mkdir(parents=True, exist_ok=True)
    fp = IPC_MESSAGES_DIR / ("%d-%s.json" % (int(time.time() * 1000), rand_id()))
    tmp = Path(str(fp) + ".tmp")
    tmp.write_text(json.dumps({
        "type": "message", "origin": ORIGIN, "groupFolder": GROUP_FOLDER,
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
        if not any(textos_pre_op.POR_CIRURGIA.get(n.upper()) for n in nomes):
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
    print("  manda quando faltar %d dia(s) ou menos" % D_MENOS)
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
            linhas.append("• %s — %s (sem texto cadastrado para esta cirurgia)"
                          % (c["data"].strftime("%d/%m"), " + ".join(c["cirurgias"])))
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

    enviados = 0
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
                    if textos_pre_op.POR_CIRURGIA.get(n.upper()))
        msg = textos_pre_op.texto(alvo, primeiro_nome(nome),
                                  c["data"].strftime("%d/%m/%Y"))
        if not msg:
            continue
        # ⛔ MARCADOR ANTES DO ENVIO. Se o IPC estourar depois disto, o
        # paciente fica sem a mensagem — e é o lado certo de errar: a outra
        # ordem manda duas vezes orientação cirúrgica.
        estado[c["id"]] = {"data": c["data"].isoformat(), "cirurgia": alvo,
                           "enviado_em": agora.isoformat(timespec="seconds")}
        grava_estado(estado)
        escreve_ipc("%s@s.whatsapp.net" % c["telefone"], msg)
        enviados += 1

    print()
    print("  ENVIADOS: %d | inativos: %d" % (enviados, len(inativos)))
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
