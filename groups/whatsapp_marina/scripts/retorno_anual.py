#!/usr/bin/env python3
"""
Lembrete de 1 ano de consulta: acha quem foi atendido há ~1 ano e não voltou,
e MANDA a mensagem — escalonada, uma task 'once' por paciente.

⛔ POR QUE ELE PASSOU A ENVIAR SOZINHO (04/12/2026). Antes ele montava a lista,
pedia "quais devem receber?" no grupo e esperava a Marina responder. Funcionou
enquanto alguém respondia: 7 mensagens entre maio e julho/2026, a última em
15/07. Depois dela, **31 listas postadas e nenhum envio** — a aprovação
item-a-item deixou de acontecer, e o pipeline virou um relatório diário que
ninguém lê.

E lista não respondida é paciente perdido CALADO: a captura do dia seguinte
sobrescreve o pending, o gate de janela do `send_retornos_batch.py` descarta
lista de ontem, e cada dia traz quem fez 1 ano NAQUELA data — nada acumula.
Cinco meses de espera não deixaram fila nenhuma para recuperar.

⚠️ CONSEQUÊNCIA DE CÓDIGO POUCO RODADO: o `clean_phone` daqui adivinhava o 9º
dígito (tirava o 9 de números de 13 dígitos) — justo o que o
`lembrete_coletar.py`, que entrega todo dia, se recusa a fazer no docstring:
"sem ADIVINHAR o 9º dígito — o resolver de JID do core resolve". Com envio
automático isso produziria "enviado" para ninguém, em volume. Corrigido junto
com a virada; nenhuma leitura do código tinha achado em 7 meses.

Travas (mesmas do aniversário, pelas mesmas razões — ver
`aniversario_coletar.py`), e aqui elas são a autorização para falar com
paciente, não detalhe de implementação:
  - `retorno_nao_enviar.json` — a ÚNICA defesa contra escrever para a família
    de um paciente falecido. A CNN não tem campo de óbito, e este pipeline
    busca justamente quem não aparece há um ano.
  - cadastro inativo (`ativo=False`) fica fora;
  - um envio por aparelho (família que divide celular recebe uma vez);
  - teto diário: acima dele NÃO ENVIA NADA e grita. A lista real tem 1 a 3
    pacientes por dia; 10 só acontece se um filtro parar de filtrar.
  - marcador do dia, gravado ANTES do primeiro agendamento: rodar duas vezes
    não manda duas vezes.

Saída: {"wakeAgent": false} sempre — envio mecânico, o agente não participa. O
resumo vai ao grupo por IPC (`avisa_grupo`), como no aniversário: com
wakeAgent=false o agente não é acordado, logo não há quem poste.

Flag --dry-run: imprime quem receberia e por que os outros foram cortados, sem
gravar pending, sem marcador e sem agendar nada.
"""

import json
import os
import random
import re
import string
import subprocess
import sys
import time
from datetime import date, timedelta
from pathlib import Path
import cnn


GROUP = Path("/workspace/group")
PENDING_FILE = GROUP / "pending_retorno.json"
EXCLUSAO = GROUP / "retorno_nao_enviar.json"
MARCADOR = GROUP / "retorno_marcador.json"
IPC_MESSAGES_DIR = Path("/workspace/ipc/messages")
BATCH = "/workspace/group/scripts/send_retornos_batch.py"

TETO_DIARIO = int(os.environ.get("RETORNO_TETO_DIARIO", "10"))


def clean_phone(raw: str) -> str | None:
    """Garante o 55 e tira lixo. NÃO mexe no 9º dígito.

    ⛔ Não "corrija" isto para tirar ou pôr o 9: o `onWhatsApp` do core decide
    entre 13 e 12 dígitos / LID consultando o servidor, e ele só acerta se
    receber o número como está no cadastro. Tirar o 9 aqui foi o que fez o
    `resolveWaJid` existir — Baileys aceita o envio e descarta calado.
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


def le_exclusao():
    """Ids que NUNCA recebem. Mantida à mão pela recepção.

    ⚠️ Pasta separada da lista do aniversário de propósito e sem alternativa: o
    container monta só `/workspace/group`, e os dois pipelines moram em grupos
    diferentes. Excluir alguém dos dois é editar DOIS arquivos.
    """
    try:
        d = json.loads(EXCLUSAO.read_text(encoding="utf-8"))
    except Exception:
        return set()
    ids = d.get("ids") if isinstance(d, dict) else d
    return {int(x) for x in (ids or []) if str(x).isdigit()}


def avisa_grupo(texto, chat_jid, group_folder):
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


def historico_do_paciente(pid, data_alvo, hoje_str):
    """(voltou, aniversario_particular) do histórico do paciente.

    - voltou: existe QUALQUER atendimento finalizado DEPOIS da data-aniversário.
      Na CNN, como no iClinic, retorno não tem tipo próprio — qualquer volta à
      clínica conta.
    - aniversario_particular: o atendimento da PRÓPRIA data-aniversário foi
      particular. O filtro vale só para esse, não para o histórico inteiro.

    ⚠️ Na CNN "particular" é um id de convênio (74466 PARTICULAR, 74543
    PARTICULAR DESCONTO), não uma string no nome. Comparar por id é mais
    seguro que por texto — era `"particular" in insurance_name.lower()`, que
    casaria com qualquer convênio novo que tivesse a palavra.
    """
    eventos = cnn.agenda(data_alvo, hoje_str, codigoPaciente=pid)
    voltou = any(
        cnn.compareceu(e) and (e.get("data") or "") > data_alvo for e in eventos
    )
    aniversario_particular = any(
        cnn.compareceu(e)
        and (e.get("data") or "") == data_alvo
        and e.get("idTipoConvenio") in cnn.CONVENIOS_PARTICULARES
        for e in eventos
    )
    return voltou, aniversario_particular


def seleciona(today):
    """(candidatos, cortes) — quem recebe e por que os outros não."""
    target_str = (today - timedelta(days=366)).strftime("%Y-%m-%d")
    hoje_str = today.strftime("%Y-%m-%d")
    cortes = {"voltou_ou_convenio": [], "tipo_de_consulta": [],
              "lista_de_exclusao": [], "inativo": [], "sem_telefone": [],
              "telefone_repetido": []}

    # ⛔ Migrado do iClinic para a Clínica nas Nuvens em 25/10/2026.
    #
    # ⚠️ Em 24/10 ficou decidido que o histórico NÃO migraria e este pipeline
    # ficaria 12 meses cego. Estava errado: conferido em 25/10, a CNN tem 495
    # atendimentos de 2025 e 430 de jan–ago/2026. O histórico VEIO, e o retorno
    # anual funciona desde o primeiro dia.
    attended_year_ago = [
        e for e in cnn.agenda(target_str, target_str)
        if cnn.compareceu(e) and e.get("idPaciente")
    ]
    if not attended_year_ago:
        return [], cortes, target_str

    # Deduplica por paciente (mais de um procedimento no mesmo dia)
    seen_pids: set = set()
    unique_events = []
    for e in attended_year_ago:
        pid = e["idPaciente"]
        if pid not in seen_pids:
            seen_pids.add(pid)
            unique_events.append(e)

    excluidos = le_exclusao()
    vistos: set = set()
    candidatos = []
    for ev in unique_events:
        pid = ev["idPaciente"]

        voltou, aniversario_particular = historico_do_paciente(
            pid, target_str, hoje_str)
        if voltou or not aniversario_particular:
            cortes["voltou_ou_convenio"].append(str(pid))
            continue

        if ev.get("idTipoConsulta") not in cnn.TIPOS_DE_CONSULTA:
            cortes["tipo_de_consulta"].append(str(pid))
            continue

        cadastro = cnn.paciente(pid)
        nome = (cadastro.get("nome") or "").strip() or ("id %s" % pid)

        if pid in excluidos:
            cortes["lista_de_exclusao"].append(nome)
            continue
        if cadastro.get("ativo") is False:
            cortes["inativo"].append(nome)
            continue

        contato = cadastro.get("contato") or {}
        phone = clean_phone(
            ev.get("telefoneCelularPaciente")
            or contato.get("telefoneCelular") or "")
        if not phone or not (cadastro.get("nome") or "").strip():
            cortes["sem_telefone"].append(nome)
            continue

        # Um envio por aparelho. Chave 55+DDD+últimos 8, para que 13 e 12
        # dígitos do mesmo celular contem como o mesmo aparelho.
        chave = "55" + phone[2:4] + phone[-8:]
        if chave in vistos:
            cortes["telefone_repetido"].append(nome)
            continue
        vistos.add(chave)

        candidatos.append({
            "nome": nome,
            "patient_id": pid,
            "telefone": phone,
            "procedimento": cnn.NOME_DO_TIPO.get(
                ev.get("idTipoConsulta"), "Consulta"),
        })

    return candidatos, cortes, target_str


def run():
    seco = "--dry-run" in sys.argv
    today = date.today()

    chat_jid = os.environ.get("NANOCLAW_CHAT_JID", "")
    group_folder = os.environ.get("NANOCLAW_GROUP_FOLDER", "whatsapp_marina")
    # ⛔ Sem o JID do grupo o `send_retornos_batch.py` grava task com
    # `targetJid` vazio, e o host deriva a pasta do targetJid: a task vira
    # sumidouro silencioso. Melhor não enviar do que enviar sem rastro.
    if not seco and not chat_jid:
        print(json.dumps({"wakeAgent": False, "data": {
            "ERRO": "NANOCLAW_CHAT_JID vazio — nada enviado",
        }}, ensure_ascii=False))
        return

    if not seco:
        try:
            if json.loads(MARCADOR.read_text(encoding="utf-8")).get(
                    "dia") == today.isoformat():
                print(json.dumps({"wakeAgent": False,
                                  "data": {"ja_rodou_hoje": True}},
                                 ensure_ascii=False))
                return
        except Exception:
            pass

    candidatos, cortes, target_str = seleciona(today)

    if seco:
        print("RETORNO ANUAL — atendidos em %s" % target_str)
        print("  receberiam: %d" % len(candidatos))
        for c in candidatos:
            print("    - %s | %s | %s" % (c["nome"], c["telefone"],
                                          c["procedimento"]))
        for motivo, nomes in cortes.items():
            if nomes:
                print("  cortados por %s: %d" % (motivo, len(nomes)))
                for n in nomes:
                    print("    - %s" % n)
        return

    if not candidatos:
        print(json.dumps({
            "wakeAgent": False,
            "data": {"message": "Nenhum paciente elegível para retorno",
                     "alvo": target_str},
        }, ensure_ascii=False))
        return

    if len(candidatos) > TETO_DIARIO:
        avisa_grupo(
            "⚠️ *Retorno anual não enviado* — %d pacientes elegíveis hoje, "
            "acima do teto de %d.\n\nA lista normal tem 1 a 3 por dia, então "
            "isso parece filtro quebrado, não dia cheio. Nada foi enviado; "
            "confira antes de liberar." % (len(candidatos), TETO_DIARIO),
            chat_jid, group_folder)
        print(json.dumps({"wakeAgent": False, "data": {
            "ERRO": "selecao acima do teto diario — NADA foi enviado",
            "selecionados": len(candidatos), "teto": TETO_DIARIO,
        }}, ensure_ascii=False))
        return

    today_display = today.strftime("%d/%m/%Y")
    PENDING_FILE.write_text(json.dumps({
        "date_captured": today.strftime("%Y-%m-%d"),
        "data": today_display,
        "timestamp": time.time(),
        "candidatos": candidatos,
    }, ensure_ascii=False, indent=2))

    # ⛔ O marcador vai ANTES do agendamento, não depois. Se o pré-check estourar
    # os 180s no meio do loop, a próxima execução do dia reenviaria para quem já
    # recebeu — e mensagem repetida é o erro que o paciente vê.
    MARCADOR.write_text(json.dumps({"dia": today.isoformat(),
                                    "total": len(candidatos)}))

    env = dict(os.environ)
    env["NANOCLAW_CHAT_JID"] = chat_jid
    env["NANOCLAW_GROUP_FOLDER"] = group_folder
    r = subprocess.run([sys.executable, BATCH, "todos"], env=env,
                       capture_output=True, text=True, timeout=120)

    if r.returncode != 0:
        # Texto literal do que falhou, sem paráfrase: resumo com cara de
        # sucesso sobre execução que falhou foi erro já cometido aqui.
        avisa_grupo(
            "⚠️ *Retorno anual falhou ao agendar* (%s).\n\n```%s```"
            % (today_display, (r.stderr or r.stdout or "sem saída")[-800:]),
            chat_jid, group_folder)
        print(json.dumps({"wakeAgent": False, "data": {
            "ERRO": "send_retornos_batch falhou",
            "returncode": r.returncode,
            "stderr": (r.stderr or "")[-800:],
        }}, ensure_ascii=False))
        return

    avisa_grupo(r.stdout.strip(), chat_jid, group_folder)
    print(json.dumps({"wakeAgent": False, "data": {
        "enviados": len(candidatos), "alvo": target_str,
    }}, ensure_ascii=False))


try:
    run()
except Exception as e:
    import traceback
    tb = traceback.format_exc()
    # ⛔ O JSON abaixo não é lido por ninguém: com wakeAgent=false o agente não
    # é acordado, e o stdout do pré-check morre no log do container. Era por
    # isso que "nenhum paciente elegível hoje" e "o script explodiu" tinham a
    # mesma aparência no grupo — nenhuma. Foi assim que 5 meses sem um único
    # envio passaram sem ninguém notar. Crash agora aparece.
    try:
        avisa_grupo(
            "⚠️ *Retorno anual falhou* hoje.\n\n```%s```" % tb[-800:],
            os.environ.get("NANOCLAW_CHAT_JID", ""),
            os.environ.get("NANOCLAW_GROUP_FOLDER", "whatsapp_marina"))
    except Exception:
        pass
    print(json.dumps({"wakeAgent": False,
                      "data": {"error": str(e), "traceback": tb}}))
