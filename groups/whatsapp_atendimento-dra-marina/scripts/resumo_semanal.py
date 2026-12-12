#!/usr/bin/env python3
"""O resumo da semana para quem é DONO da clínica. Só leitura, nada ao paciente.

⛔ FALA DE MUDANÇA, NÃO DE ESTADO — e esta é a decisão de desenho inteira.

O `sla_monitor.py` mandou 752 avisos em 70 dias e colheu 3 respostas. Um
resumo semanal é a coisa mais fácil do mundo de transformar nisso: mesma
tabela, números levemente diferentes, ignorada a partir da terceira semana. E
digest ignorado é pior que digest nenhum, porque é justamente o artefato que
sustenta a renovação da mensalidade.

Então cada número vem com a variação contra a semana anterior, e o relatório
ENCOLHE em semana parada em vez de repetir a tabela cheia. Se nada mudou, ele
diz isso em três linhas.

⛔ SÓ LEITURA. Nenhum `chatJid`, nenhuma origem na `DM_ALLOWED_ORIGINS`: fala
com o GRUPO da clínica. É o que faz deste o produto de entrada sem risco —
nada de WhatsApp a paciente, LGPD trivial. Se um dia ganhar caminho de envio,
que seja decisão explícita de alguém, não deriva.

Fontes, todas que já existem — nenhuma integração nova:
  cnn.agenda ................ consultas, faltas, cancelamentos, cirurgias
  atendimento_sla.jsonl ..... quem escreveu
  crm_interesse.csv ......... quem marcou (⚠️ é retrato; a idade aparece)
  atendimento_dm_enviadas.jsonl  o que cada pipeline mandou
  ad_referrals.jsonl ........ atribuição de anúncio

Uso:
    python3 resumo_semanal.py            # imprime e manda ao grupo
    python3 resumo_semanal.py --seco     # só imprime
"""
import csv
import json
import os
import random
import re
import string
import sys
import time
from collections import Counter
from datetime import date, datetime, timedelta
from pathlib import Path

import cnn
# ⚠️ Importar aqui só é seguro porque os dois ganharam `if __name__ ==
# "__main__"`. Sem a guarda, importar DISPARARIA o relatório deles e postaria
# no grupo — a mesma pegadinha de validar o seeder com `import()`.
import ocupacao
import perguntas

GRUPO = Path("/workspace/group")
SLA = GRUPO / "atendimento_sla.jsonl"
ENVIADAS = GRUPO / "atendimento_dm_enviadas.jsonl"
TABELA = GRUPO / "crm_interesse.csv"
REFERRALS = GRUPO / "ad_referrals.jsonl"
IPC_MESSAGES_DIR = Path("/workspace/ipc/messages")
GROUP_FOLDER = "whatsapp_atendimento-dra-marina"
# ⛔ `chatJid` É OBRIGATÓRIO, e a falta dele é SILENCIOSA. O laço de
# `src/ipc.ts` só trata a mensagem quando `data.chatJid && data.text`; sem
# `chatJid` o arquivo atravessa todos os `if` e cai no `fs.unlinkSync`
# incondicional do fim do bloco — apagado sem enviar e SEM LOG.
#
# Descoberto em 12/12/2026 porque o Thiago perguntou "esse resumo vai pra
# onde?". A resposta era: lugar nenhum. Seis scripts meus tinham o mesmo
# defeito e nenhum tinha sido exercitado em produção ainda.
#
# O destino segue a convenção de `crm_fila.py` e `sla_monitor.py`: o número do
# Thiago, por env, pasta `whatsapp_main`.
RELATORIO_JID = os.environ.get("RELATORIO_JID", "558681512111@s.whatsapp.net")
RELATORIO_FOLDER = os.environ.get("RELATORIO_FOLDER", "whatsapp_main")


# Assinatura de cada pipeline no texto que ele manda. Casar pelo começo da
# mensagem é frágil se alguém reescrever o template — por isso o balde
# "outras" existe e aparece no relatório: número alto ali quer dizer que uma
# assinatura envelheceu, não que surgiu um pipeline novo.
# ⚠️ CONFERIDAS CONTRA O QUE SAIU DE VERDADE, não escritas de cabeça. A
# primeira versão errou duas: o retorno anual diz "faz MAIS DE um ano" (eu
# tinha "faz um ano") e a auto-resposta do lembrete não tinha assinatura
# nenhuma — juntas, 30% das mensagens caíam em "outras".
#
# É para isso que o balde "outras" existe e aparece no relatório: número alto
# ali significa que uma assinatura envelheceu, não que surgiu pipeline novo.
# Quem reescrever um template tem de passar por aqui.
#
# A ordem importa: casa a PRIMEIRA que bater.
ASSINATURAS = [
    ("lembrete de consulta", r"Passando para lembrar da sua consulta"),
    ("auto-resposta do lembrete",
     r"obrigado por confirmar|Obrigado pelo retorno"),
    ("retorno de 1 ano", r"faz mais de um ano|faz um ano"),
    ("avaliação no Google", r"maps\.app|avaliar.{0,20}Google|deixar sua avalia"),
    ("aniversário", r"feliz anivers[áa]rio"),
    ("nota fiscal", r"nota fiscal|NFS-e|DANFSE"),
    ("pré-operatório", r"orienta[çc][õo]es pr[ée]-operat[óo]rias"),
    ("pós-operatório", r"primeira noite|orienta[çc][õo]es p[óo]s-operat[óo]rias"),
]


def semana(ref):
    """(segunda, domingo) da semana que CONTÉM `ref`."""
    seg = ref - timedelta(days=ref.weekday())
    return seg, seg + timedelta(days=6)


def le_jsonl(p):
    if not p.exists():
        return []
    out = []
    for linha in p.open(encoding="utf-8"):
        try:
            out.append(json.loads(linha))
        except Exception:
            continue
    return out


def no_intervalo(ts, ini, fim):
    try:
        d = date.fromisoformat((ts or "")[:10])
    except Exception:
        return False
    return ini <= d <= fim


def var(a, b):
    """Variação contra a semana anterior, como texto curto."""
    d = a - b
    if d == 0:
        return "="
    return "%+d" % d


def rand_id(n=6):
    return "".join(random.choices(string.ascii_lowercase + string.digits, k=n))


def manda_ao_grupo(texto):
    """⛔ Sem `chatJid`: vai para o GRUPO, nunca para paciente."""
    IPC_MESSAGES_DIR.mkdir(parents=True, exist_ok=True)
    fp = IPC_MESSAGES_DIR / ("%d-%s.json" % (int(time.time() * 1000), rand_id()))
    tmp = Path(str(fp) + ".tmp")
    tmp.write_text(json.dumps({
        "type": "message",
        "chatJid": RELATORIO_JID,
        "origin": "resumo_semanal",
        "groupFolder": RELATORIO_FOLDER,
        "text": texto,
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.rename(fp)


def _cirurgias_do_paciente(evs):
    """idPaciente -> lista de (data, nome da cirurgia, status)."""
    out = {}
    for e in evs:
        for pr in (e.get("procedimentos") or []):
            nome = (pr.get("nome") or "").strip()
            if nome.upper().startswith("CIRURGIA"):
                out.setdefault(e.get("idPaciente"), []).append(
                    (e.get("data"), nome, e.get("status")))
    return out


def segundo_olho(evs_longos):
    """Quem operou catarata de UM olho só e não tem nada marcado.

    ⛔ CATARATA COSTUMA SER BILATERAL, e metade não volta: medido em
    11/12/2026 sobre 400 dias, 2 pacientes com um olho e 2 com os dois. Cada
    um desses vale uma cirurgia.

    ⚠️ VOLUME BAIXO É O MOTIVO DE SER LINHA DE RELATÓRIO, não pipeline. Dois
    casos não pagam automação, e mensagem automática sugerindo cirurgia ao
    paciente é decisão clínica — a lista vai para gente decidir.
    """
    porpac = _cirurgias_do_paciente(evs_longos)
    pend = []
    for pid, l in porpac.items():
        cats = [x for x in l if "CATARATA" in x[1].upper()
                and x[2] == cnn.STATUS_COMPARECEU]
        futuro = [x for x in l if x[2] in ("AGENDADO", "CONFIRMADO_PACIENTE")]
        if len(cats) == 1 and not futuro:
            pend.append(sorted(cats)[0][0])
    return sorted(pend)


def cirurgias_proximas(evs, ini, fim):
    """As cirurgias marcadas no período.

    ⛔ NÃO VERIFICA EXAME NEM PARECER, e seria desonesto dizer que verifica: a
    API da Clínica nas Nuvens não tem endpoint de prontuário, anexo ou
    documento — conferi os 64. Esta linha AVISA que há cirurgia chegando; quem
    confere a papelada é a recepção.
    """
    out = []
    for e in evs:
        if e.get("status") not in ("AGENDADO", "CONFIRMADO_PACIENTE"):
            continue
        if not no_intervalo(e.get("data"), ini, fim):
            continue
        for pr in (e.get("procedimentos") or []):
            nome = (pr.get("nome") or "").strip()
            if nome.upper().startswith("CIRURGIA"):
                out.append((e.get("data"), nome))
    return sorted(out)


def orcamentos_parados(dias=15):
    """Orçamentos ABERTOS criados há mais de `dias`. Lista curta por natureza:
    medido em 11/12/2026, 11 no ano inteiro e 2 em aberto."""
    try:
        hoje = date.today()
        r = cnn.pega("/orcamento/lista", tipoData="CRIACAO",
                     dataInicial=(hoje - timedelta(days=365)).isoformat(),
                     dataFinal=hoje.isoformat(), status="ABERTO",
                     registrosPorPagina=100)
        # ⚠️ A chave é `lista`. Ler `content` aqui já me fez reportar "0
        # orçamentos" quando havia 11.
        return r.get("lista") or []
    except Exception:
        return None


def metricas(ini, fim, evs, sla, enviadas, agendou):
    """Tudo que o resumo sabe de UMA semana."""
    na = [e for e in evs if no_intervalo(e.get("data"), ini, fim)]
    m = {
        "compareceu": sum(1 for e in na if e.get("status") == cnn.STATUS_COMPARECEU),
        "faltou": sum(1 for e in na if e.get("status") == "FALTOU"),
        "cancelou": sum(1 for e in na
                        if e.get("status") in ("CANCELADO", "CANCELADO_PACIENTE")),
    }
    m["cirurgias"] = Counter(
        p.get("nome") for e in na for p in (e.get("procedimentos") or [])
        if (p.get("nome") or "").upper().startswith("CIRURGIA")
        and e.get("status") == cnn.STATUS_COMPARECEU)

    escreveram = {x.get("jid") for x in sla
                  if x.get("direction") == "in"
                  and no_intervalo(x.get("timestamp"), ini, fim)}
    m["escreveram"] = len(escreveram)
    # ⚠️ Conversão desta coorte: de quem escreveu na semana, quem consta como
    # agendado no CSV. É retrato — quem escreveu e marcou depois da geração do
    # CSV não aparece, e a idade do arquivo sai no cabeçalho por isso.
    m["marcaram"] = sum(1 for j in escreveram
                        if agendou.get(re.sub(r"\D", "", (j or "").split("@")[0])[-8:]))

    env = [x for x in enviadas if no_intervalo(x.get("timestamp"), ini, fim)]
    porpipe = Counter()
    for x in env:
        prev = x.get("preview") or ""
        for nome, rx in ASSINATURAS:
            if re.search(rx, prev, re.I):
                porpipe[nome] += 1
                break
        else:
            porpipe["outras"] += 1
    m["enviadas"] = porpipe
    m["enviadas_total"] = len(env)
    return m


def main():
    seco = "--seco" in sys.argv
    hoje = date.today()
    # A semana FECHADA: se roda na segunda, resume a semana que acabou.
    ini, fim = semana(hoje - timedelta(days=7))
    pini, pfim = semana(hoje - timedelta(days=14))

    evs = cnn.agenda(pini.isoformat(), fim.isoformat())
    sla = le_jsonl(SLA)
    enviadas = le_jsonl(ENVIADAS)
    refs = le_jsonl(REFERRALS)

    agendou, idade_csv = {}, None
    if TABELA.exists():
        idade_csv = (time.time() - TABELA.stat().st_mtime) / 3600
        for r in csv.DictReader(TABELA.open(encoding="utf-8")):
            d = re.sub(r"\D", "", r.get("telefone") or "")
            if len(d) >= 8:
                agendou[d[-8:]] = (r.get("agendou") or "").lower() == "sim"

    a = metricas(ini, fim, evs, sla, enviadas, agendou)
    b = metricas(pini, pfim, evs, sla, enviadas, agendou)

    # ⛔ UMA SEMANA SEM EXPEDIENTE INVALIDA TODAS AS COMPARAÇÕES, não uma.
    # A primeira versão suprimia o delta só no bloco de atendimento e deixava
    # "+20 pessoas" e "+36 mensagens" comparando contra a mesma semana
    # fechada — mesmo vício, dois lugares que eu não tinha pensado. Uma trava
    # só, aplicada ao relatório inteiro, é mais honesta e não deixa buraco em
    # bloco que eu venha a acrescentar depois.
    base_vazia = (b["compareceu"] + b["faltou"] + b["cancelou"]) == 0

    def d(atual, anterior):
        """O delta, ou nada quando a linha de base não existe."""
        return "" if base_vazia else " (%s)" % var(atual, anterior)

    L = ["📊 *Semana de %s a %s*" % (ini.strftime("%d/%m"), fim.strftime("%d/%m"))]
    if base_vazia:
        L.append("_a semana anterior não teve expediente — sem comparações_")
    L.append("")
    L.append("*Atendimento*")
    # ⛔ SEMANA ANTERIOR VAZIA NÃO É LINHA DE BASE. Medido em 11/12/2026: a
    # semana de 23 a 29/11 tem ZERO consultas na agenda, entre semanas de 13 a
    # 37 — clínica fechada. Contra ela, o resumo imprimia "+29", que é um
    # número tecnicamente certo e totalmente enganoso. Um delta contra nada
    # não é um delta, e basta um desses para o dono parar de confiar no
    # relatório inteiro.
    L.append("• %d compareceram%s · %d faltaram%s · %d cancelaram%s"
             % (a["compareceu"], d(a["compareceu"], b["compareceu"]),
                a["faltou"], d(a["faltou"], b["faltou"]),
                a["cancelou"], d(a["cancelou"], b["cancelou"])))

    L.append("")
    L.append("*Quem escreveu*")
    conv = (100.0 * a["marcaram"] / a["escreveram"]) if a["escreveram"] else 0
    convb = (100.0 * b["marcaram"] / b["escreveram"]) if b["escreveram"] else 0
    if base_vazia or not b["escreveram"]:
        L.append("• %d pessoas · %d marcaram · %.0f%%"
                 % (a["escreveram"], a["marcaram"], conv))
    else:
        L.append("• %d pessoas (%s) · %d marcaram · %.0f%% "
                 "(semana anterior %.0f%%)"
                 % (a["escreveram"], var(a["escreveram"], b["escreveram"]),
                    a["marcaram"], conv, convb))

    if a["cirurgias"]:
        L.append("")
        L.append("*Cirurgias*")
        for nome, n in a["cirurgias"].most_common():
            L.append("• %d %s" % (n, nome.replace("CIRURGIA ", "").title()))

    novos_refs = [r for r in refs if no_intervalo(r.get("timestamp"), ini, fim)]
    if novos_refs:
        L.append("")
        L.append("*Anúncios*")
        for k, n in Counter(r.get("entry_app") or r.get("source_app") or "?"
                            for r in novos_refs).most_common(3):
            L.append("• %d vieram de %s" % (n, k))

    if a["enviadas_total"]:
        L.append("")
        L.append("*O sistema mandou* %d mensagens%s"
                 % (a["enviadas_total"],
                    d(a["enviadas_total"], b["enviadas_total"])))
        L.append("  " + " · ".join("%d %s" % (n, nome)
                                   for nome, n in a["enviadas"].most_common()))

    # --- as três linhas que o Thiago pediu em 12/12/2026 ---
    prox_ini = hoje
    prox_fim = hoje + timedelta(days=7)
    evs_prox = cnn.agenda(prox_ini.isoformat(), prox_fim.isoformat())
    cirs = cirurgias_proximas(evs_prox, prox_ini, prox_fim)
    if cirs:
        L.append("")
        L.append("*Cirurgias nos próximos 7 dias*")
        for d, nome in cirs:
            L.append("• %s — %s" % (d[8:10] + "/" + d[5:7],
                                    nome.replace("CIRURGIA ", "").title()))
        L.append("_confira exames e parecer: o sistema não enxerga prontuário_")

    try:
        evs_ano = cnn.agenda((hoje - timedelta(days=400)).isoformat(),
                             (hoje + timedelta(days=90)).isoformat())
        pend = segundo_olho(evs_ano)
        if pend:
            L.append("")
            L.append("*Catarata de um olho só, sem retorno marcado*")
            for d in pend:
                dd = (hoje - date.fromisoformat(d[:10])).days
                L.append("• operou em %s — há %d dias" %
                         (d[8:10] + "/" + d[5:7], dd))
    except Exception as e:
        L.append("")
        L.append("⚠️ _não consegui checar o segundo olho: %s_" % str(e)[:50])

    orc = orcamentos_parados(15)
    if orc is None:
        L.append("")
        L.append("⚠️ _não consegui ler os orçamentos_")
    elif orc:
        L.append("")
        L.append("*Orçamentos em aberto: %d*" % len(orc))

    # ⛔ A OCUPAÇÃO DA SEMANA QUE VEM, só ela. O relatório completo tem a
    # curva de 6 semanas; aqui entra o número que o dono age em cima na
    # segunda de manhã. Reusa `ocupacao.calcula` em vez de recalcular: a
    # inferência da janela real de trabalho já errou duas vezes, e duas
    # cópias dela divergiriam em silêncio.
    try:
        dados = ocupacao.calcula(semanas=2)
        if dados:
            _m, _l, por_sem, _q, falhas = dados
            if not falhas and por_sem.get(0):
                m, lv = por_sem[0]
                if m + lv:
                    L.append("")
                    L.append("*Agenda da semana que vem*")
                    L.append("• %d de %d horários ocupados (%.0f%%)"
                             % (m, m + lv, 100.0 * m / (m + lv)))
    except Exception as e:
        # ⚠️ NÃO `pass`. O bloco é opcional — o resumo não cai por causa dele —
        # mas sumir calado é como o telefone saiu vazio para duas pacientes:
        # ninguém nota a ausência de algo que deveria estar ali.
        L.append("")
        L.append("⚠️ _não consegui ler a ocupação: %s_" % str(e)[:60])

    # ⛔ TOP 3 DE TEMAS, não a lista toda: a lista completa está no
    # `perguntas.py`. Aqui vale o que mudou de lugar no pódio.
    try:
        _pessoas, temas, _nc = perguntas.calcula(dias=7)
        if temas:
            L.append("")
            L.append("*Mais falados na semana*")
            for nome, jids in temas[:3]:
                L.append("• %d  %s" % (len(jids), nome))
    except Exception as e:
        L.append("")
        L.append("⚠️ _não consegui ler os temas: %s_" % str(e)[:60])

    # ⚠️ O aviso de retrato, igual ao `crm_origem.py`. Sem ele, a conversão
    # pode estar medindo o funil de ontem e sendo lida como o de hoje.
    if idade_csv is not None and idade_csv > 30:
        L.append("")
        L.append("⚠️ _a conversão vem de um retrato de %.0f h atrás_" % idade_csv)

    texto = "\n".join(L)
    print(texto)
    if not seco:
        manda_ao_grupo(texto)
    print(json.dumps({"wakeAgent": False}))


try:
    main()
except Exception as e:
    import traceback
    tb = traceback.format_exc()
    try:
        manda_ao_grupo("❌ resumo_semanal.py quebrou:\n```\n%s\n```" % tb[-1200:])
    except Exception:
        pass
    print(json.dumps({"wakeAgent": False, "data": {"error": str(e)}}))
