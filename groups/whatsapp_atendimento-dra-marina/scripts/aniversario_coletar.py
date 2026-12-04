#!/usr/bin/env python3
"""Felicitação de aniversário: escolhe QUEM recebe e agenda os envios.

Uso:
  python3 aniversario_coletar.py            # seleciona e agenda
  python3 aniversario_coletar.py --dry-run  # mostra a seleção, não agenda nada

⛔ O VALOR DESTE SCRIPT ESTÁ NAS EXCLUSÕES, NÃO NO ENVIO.

Mandar parabéns é trivial: um endpoint e um template. O que custa caro é mandar
para quem não deveria receber, e numa oftalmologia com pacientes idosos, ao
longo de ~3.300 envios por ano, "quem não deveria" aparece sozinho.

⛔⛔ O RISCO QUE NÃO TEM CONSERTO: PACIENTE FALECIDO.
A Clínica nas Nuvens NÃO tem campo de óbito — as chaves do cadastro são
`ativo, contato, cpfcnpj, dataNascimento, endereco, estrangeiro, genero, id,
idNacionalidade, idOrigem, nome, nomeSocial, numeroControle,
numeroIdentificacao, sexo`. Conferido na API em 04/12/2026.

Então não existe filtro automático que resolva isso, e este script não finge
que existe. O que ele faz é reduzir a superfície:
  - só quem teve atendimento nos últimos 2 anos (decisão do Thiago, 04/12);
  - `aniversario_nao_enviar.json`, lista mantida à mão pela recepção.
A lista de exclusão É PARTE DO PIPELINE, não um extra. Quando a recepção
souber de um falecimento, o id entra lá.

OUTRAS TRAVAS, cada uma com um caso real observado em 04/12:
  - MENORES ficam de fora. O telefone cadastrado é do responsável: havia uma
    paciente de 13 anos com o MESMO número de uma senhora de 67.
  - UM ENVIO POR APARELHO. Os 9 aniversariantes daquele dia davam 9 mensagens
    para 8 celulares, porque mãe e filha dividem o número.
  - INATIVOS (`ativo=False`) ficam de fora.
  - SEM TELEFONE fica de fora, obviamente.
  - EXACTLY-ONCE POR DIA: um marcador diário impede envio duplicado se a tarefa
    rodar duas vezes.

Imprime {"wakeAgent": false} — envio mecânico, o agente não é acordado.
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

GROUP = os.environ.get("NANOCLAW_GROUP_DIR", "/workspace/group")
IPC_TASKS_DIR = Path("/workspace/ipc/tasks")

EXCLUSAO = Path(GROUP) / "aniversario_nao_enviar.json"
ENVIADOS = Path(GROUP) / "aniversario_enviados.jsonl"
MARCADOR = Path(GROUP) / "aniversario_ultimo_dia.json"

IDADE_MINIMA = 18
# Janela de "ainda é paciente". Dois anos foi a escolha do Thiago em 04/12:
# cobre quem tem relação viva com a clínica e corta cadastro abandonado, que é
# onde mora a maior parte do risco de mandar para quem não deveria.
ANOS_DE_RELACAO = int(os.environ.get("ANIVERSARIO_ANOS_RELACAO", "2"))

# ⛔ TETO DIÁRIO — proteção contra o caso ruim, não contra o caso normal.
#
# A média medida em 04/12/2026 foi 5 envios por dia (9 aniversariantes, 4
# cortados). Quarenta é muito acima de qualquer dia plausível; se a seleção
# passar disso, o provável não é um dia cheio de aniversários — é um filtro
# que parou de filtrar (a consulta à agenda falhando devolve False, mas uma
# mudança na API poderia devolver tudo).
#
# Nesse caso o script manda ZERO e grita, em vez de mandar duzentas. Disparo
# em massa para quem não esperava é exatamente o que faz a Meta bloquear o
# número, e o número é o do atendimento da clínica.
TETO_DIARIO = int(os.environ.get("ANIVERSARIO_TETO_DIARIO", "40"))


def rand_id(n=6):
    return "".join(random.choices(string.ascii_lowercase + string.digits, k=n))


def write_ipc_task(data):
    IPC_TASKS_DIR.mkdir(parents=True, exist_ok=True)
    fp = IPC_TASKS_DIR / ("%d-%s.json" % (int(time.time() * 1000), rand_id()))
    tmp = Path(str(fp) + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2))
    tmp.rename(fp)
    time.sleep(0.05)


GRUPO_JID = os.environ.get("NANOCLAW_CHAT_JID", "120363287717747603@g.us")
IPC_MESSAGES_DIR = Path("/workspace/ipc/messages")


def avisa_grupo(texto):
    """Resumo diário NO GRUPO. Mecânico, sem acordar o agente.

    ⛔ Existe porque o Thiago optou por enviar desde o primeiro dia, sem semana
    de observação. Sem este resumo, mensagens sairiam para pacientes todo dia
    e ninguém na clínica saberia para quem — e o primeiro erro só apareceria
    pela reclamação de alguém. Com ele, a conferência é diária e barata.

    Mensagem para GRUPO não precisa de `origin`: a allowlist do core gateia
    conversa 1:1 com paciente, que é outra coisa.
    """
    IPC_MESSAGES_DIR.mkdir(parents=True, exist_ok=True)
    fp = IPC_MESSAGES_DIR / ("%d-%s.json" % (int(time.time() * 1000), rand_id()))
    tmp = Path(str(fp) + ".tmp")
    tmp.write_text(json.dumps({
        "type": "message",
        "chatJid": GRUPO_JID,
        "text": texto,
        "groupFolder": os.environ.get("NANOCLAW_GROUP_FOLDER",
                                      "whatsapp_atendimento-dra-marina"),
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
    }, ensure_ascii=False, indent=2))
    tmp.rename(fp)


def le_exclusao():
    """Ids que NUNCA recebem. Mantida à mão pela recepção."""
    try:
        d = json.loads(EXCLUSAO.read_text(encoding="utf-8"))
    except Exception:
        return set()
    # Aceita {"ids": [...]} ou uma lista crua, para não quebrar por formato.
    ids = d.get("ids") if isinstance(d, dict) else d
    return {int(x) for x in (ids or []) if str(x).isdigit()}


def so_digitos(s):
    return "".join(c for c in (s or "") if c.isdigit())


def teve_atendimento_recente(id_paciente, hoje):
    """Alguma consulta nos últimos N anos?

    ⚠️ Erro aqui é ASSIMÉTRICO: na dúvida, NÃO mandar. Se a consulta à agenda
    falhar, devolve False — perder uma felicitação não custa nada, mandar para
    quem não devia custa caro.
    """
    desde = (hoje - timedelta(days=365 * ANOS_DE_RELACAO)).isoformat()
    try:
        d = cnn.pega("/agenda/lista", dataPor="AGENDAMENTO",
                     dataInicial=desde, dataFinal=hoje.isoformat(),
                     codigoPaciente=id_paciente, registrosPorPagina=1)
    except Exception:
        return False
    return bool(d.get("lista"))


def seleciona(hoje):
    """Devolve (escolhidos, motivos_de_corte)."""
    bruto = cnn.pega("/paciente/aniversariantes",
                     dataInicial=hoje.isoformat(),
                     registrosPorPagina=100).get("lista") or []
    excluidos = le_exclusao()
    cortes = {"lista_de_exclusao": [], "menor": [], "inativo": [],
              "sem_telefone": [], "sem_atendimento_recente": [],
              "telefone_repetido": []}
    escolhidos, vistos = [], set()

    for p in bruto:
        nome, pid = p.get("nome") or "?", p.get("id")
        if pid in excluidos:
            cortes["lista_de_exclusao"].append(nome); continue
        if (p.get("idade") or 0) < IDADE_MINIMA:
            cortes["menor"].append(nome); continue
        try:
            det = cnn.paciente(pid)
        except Exception:
            cortes["inativo"].append(nome + " (cadastro ilegível)"); continue
        if det.get("ativo") is False:
            cortes["inativo"].append(nome); continue
        tel = so_digitos((det.get("contato") or {}).get("telefoneCelular"))
        if not tel:
            cortes["sem_telefone"].append(nome); continue
        if not teve_atendimento_recente(pid, hoje):
            cortes["sem_atendimento_recente"].append(nome); continue
        # ⛔ Um envio por APARELHO. Família que divide celular recebe uma vez.
        if tel in vistos:
            cortes["telefone_repetido"].append(nome); continue
        vistos.add(tel)
        escolhidos.append({"id": pid, "nome": nome, "telefone": "55" + tel,
                           "idade": p.get("idade")})
    return escolhidos, cortes


def main():
    seco = "--dry-run" in sys.argv
    hoje = date.today()

    # Exactly-once por dia: a tarefa rodando duas vezes não manda duas vezes.
    if not seco:
        try:
            if json.loads(MARCADOR.read_text(encoding="utf-8")).get("dia") == hoje.isoformat():
                print(json.dumps({"wakeAgent": False,
                                  "data": {"ja_rodou_hoje": True}}, ensure_ascii=False))
                return
        except Exception:
            pass

    escolhidos, cortes = seleciona(hoje)

    if seco:
        print("ANIVERSARIANTES DE %s" % hoje.isoformat())
        print("  receberiam: %d" % len(escolhidos))
        for e in escolhidos:
            print("    - %s (%s anos) %s" % (e["nome"], e["idade"], e["telefone"]))
        for motivo, nomes in cortes.items():
            if nomes:
                print("  cortados por %s: %d" % (motivo, len(nomes)))
                for n in nomes:
                    print("    - %s" % n)
        return

    if len(escolhidos) > TETO_DIARIO:
        print(json.dumps({"wakeAgent": False, "data": {
            "ERRO": "selecao acima do teto diario — NADA foi enviado",
            "selecionados": len(escolhidos), "teto": TETO_DIARIO,
            "suspeita": "algum filtro parou de filtrar; conferir antes de liberar",
        }}, ensure_ascii=False))
        return

    # Envios escalonados: jitter de 3 a 9 min. Cinco mensagens saindo no mesmo
    # segundo parecem disparo de lista — e são, se saírem assim.
    base = datetime.now()
    accum = timedelta(0)
    for i, e in enumerate(escolhidos):
        if i > 0:
            accum += timedelta(seconds=random.randint(180, 540))
        quando = (base + accum).strftime("%Y-%m-%dT%H:%M:%S")
        nome_safe = e["nome"].replace('"', "").replace("\\", "")
        write_ipc_task({
            "type": "schedule_task",
            "taskId": "aniversario-%d-%s" % (int(time.time() * 1000), rand_id()),
            "prompt": "<internal>Felicitação de aniversário agendada.</internal>",
            "script": ('python3 /workspace/group/scripts/send_aniversario.py '
                       '"%s" "%s"' % (nome_safe, e["telefone"])),
            "schedule_type": "once",
            "schedule_value": quando,
            "context_mode": "isolated",
            "targetJid": os.environ.get("NANOCLAW_CHAT_JID", ""),
            "createdBy": os.environ.get("NANOCLAW_GROUP_FOLDER",
                                        "whatsapp_atendimento-dra-marina"),
            "timestamp": datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%S.000Z"),
        })

    with ENVIADOS.open("a", encoding="utf-8") as f:
        for e in escolhidos:
            f.write(json.dumps({"dia": hoje.isoformat(), **e}, ensure_ascii=False) + "\n")
    MARCADOR.write_text(json.dumps({"dia": hoje.isoformat(),
                                    "agendados": len(escolhidos)}, ensure_ascii=False))

    linhas = ["🎂 *Aniversariantes de hoje*", ""]
    if escolhidos:
        linhas.append("Felicitação enviada a *%d*:" % len(escolhidos))
        linhas += ["• %s (%s anos)" % (e["nome"], e["idade"]) for e in escolhidos]
    else:
        linhas.append("_Ninguém elegível hoje._")
    cortados = {k: v for k, v in cortes.items() if v}
    if cortados:
        linhas += ["", "*Não receberam:*"]
        for motivo, nomes in cortados.items():
            linhas.append("• %s (%d): %s" % (motivo.replace("_", " "), len(nomes),
                                             ", ".join(nomes)))
    linhas += ["", "_Para excluir alguém em definitivo, avise a recepção: o id "
               "entra em `aniversario_nao_enviar.json`._"]
    avisa_grupo("\n".join(linhas))

    print(json.dumps({"wakeAgent": False, "data": {
        "dia": hoje.isoformat(),
        "agendados": len(escolhidos),
        "nomes": [e["nome"] for e in escolhidos],
        "cortes": {k: len(v) for k, v in cortes.items() if v},
        "cortados": {k: v for k, v in cortes.items() if v},
    }}, ensure_ascii=False))


if __name__ == "__main__":
    main()
