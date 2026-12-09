#!/usr/bin/env python3
"""A tabela do que acontece ANTES da consulta.

Uma linha por pessoa que escreveu no WhatsApp do atendimento, com o que deu
nisso: marcou, compareceu, ou sumiu. Serve para analisar — não para trabalhar
lead no dia a dia (isso é quadro, e é outro passo).

⛔ POR QUE ISTO EXISTE. A Clínica nas Nuvens só conhece quem já marcou pelo
menos uma consulta. Tudo que acontece antes disso — quem perguntou preço e
sumiu, quem conversou vinte mensagens e não marcou — não existia em lugar
nenhum. Medido na primeira rodada (01/10 a 09/12/2026): 598 pessoas
escreveram, 97 foram agendadas, 79 compareceram. **84% não chega a marcar.**

⚠️ E O NÚMERO ESTÁ INFLADO, DE PROPÓSITO ATÉ ALGUÉM LIMPAR. As conversas mais
longas da primeira rodada eram a própria Marina (482 mensagens), "Taxas de
Sala", o Hospital do Olho, a Clínica Namir — fornecedor e contato interno, não
lead. Um funil que começa com o Hospital do Olho como "interessado" nasce
inútil. Por isso cada linha traz `suspeita` e `motivo_suspeita` em vez de a
gente fingir que o filtro é perfeito: dá para revisar e mover para
`crm_nao_lead.json`, que é a lista mantida à mão.

⛔ A AGENDA É CONSULTADA ATÉ O FUTURO, e isso não é detalhe: quem escreveu em
outubro e marcou para janeiro apareceria como "perdido" se a janela terminasse
hoje. A janela vai até hoje+150 dias.

Uso:
    python3 crm_tabela.py                 # resumo + grava o CSV
    python3 crm_tabela.py --desde 2026-11-01
    python3 crm_tabela.py --resumo        # só o resumo, não grava
"""

import csv
import json
import os
import re
import sys
from collections import defaultdict
from datetime import date, datetime, timedelta
from pathlib import Path

import cnn

GRUPO = Path("/workspace/group")
SLA = GRUPO / "atendimento_sla.jsonl"
NAO_LEAD = GRUPO / "crm_nao_lead.json"
SAIDA = GRUPO / "crm_interesse.csv"

# Nome de contato que denuncia organização, não paciente. Só levanta suspeita
# — quem decide é gente, e a decisão vira linha no crm_nao_lead.json.
PISTAS_ORG = re.compile(
    r"\b(hospital|cl[ií]nica|lab(orat[óo]rio)?|cart[óo]rio|taxas?|sala|"
    r"contabilidade|cont[áa]bil|banco|loja|farm[áa]cia|[óo]ptica|optica|"
    r"distribuidora|suporte|financeiro|cobran[çc]a|secretaria|orienta[çc][ãa]o|"
    # ⚠️ "fam[íi]lia" e "dra?" SAÍRAM daqui depois de pegarem lead de verdade na
    # revisão do Thiago (09/12/2026): "Adv Dr Jôfre Santos" abrindo com "Quero
    # marcar minha consulta!", "Família 🫶🏻g" com "Como é feita a avaliação?" e
    # "Família😍" pedindo informação. Nome de contato de WhatsApp é como a
    # pessoa se chama, não o que ela é — muita gente salva o próprio número
    # como "Família". Quem tem nome ambíguo E é interno entra na lista à mão.
    r"bpo|equipe|vendas|comercial)\b", re.I)
# Conversa gigante quase nunca é lead: é fornecedor ou gente da casa.
MUITAS_MENSAGENS = 40


def chave(tel):
    """55 + DDD + 8 últimos. Faz 12 e 13 dígitos do mesmo celular baterem.

    ⚠️ Mesma chave do `lembrete_coletar.py`. Não "melhore" para comparar o
    número inteiro: metade dos cadastros tem o 9º dígito e metade não, e
    comparar string crua rachava a mesma pessoa em duas linhas.
    """
    d = "".join(c for c in str(tel or "") if c.isdigit())
    if len(d) < 10:
        return None
    if not d.startswith("55"):
        d = "55" + d
    return "55" + d[2:4] + d[-8:]


def le_nao_lead():
    """Telefones que NUNCA são lead, decididos por gente.

    ⚠️ Aceita três formatos de propósito: lista de strings, `{"telefones":
    [...]}` e lista de objetos `{"telefone": ..., "quem": ...}`. O terceiro é o
    que se usa — uma lista de números sem o nome ao lado é impossível de
    revisar seis meses depois, e aí ninguém mexe nela nunca mais.
    """
    try:
        d = json.loads(NAO_LEAD.read_text(encoding="utf-8"))
    except Exception:
        return set()
    itens = d.get("telefones") if isinstance(d, dict) else d
    saida = set()
    for x in (itens or []):
        k = chave(x.get("telefone") if isinstance(x, dict) else x)
        if k:
            saida.add(k)
    return saida


def conversas(desde):
    """Uma entrada por pessoa, com o que ela mandou e o que recebeu."""
    por_pessoa = defaultdict(lambda: {
        "entrada": 0, "saida": 0, "primeira": None, "ultima": None,
        "primeiro_texto": "", "nome": "", "dias": set()})
    for linha in SLA.open(encoding="utf-8"):
        try:
            m = json.loads(linha)
        except Exception:
            continue
        ts = m.get("timestamp") or ""
        if ts[:10] < desde:
            continue
        k = chave(m.get("phone") or (m.get("jid") or "").split("@")[0])
        if not k:
            continue
        p = por_pessoa[k]
        if m.get("direction") == "in":
            p["entrada"] += 1
            p["dias"].add(ts[:10])
            if p["primeira"] is None or ts < p["primeira"]:
                p["primeira"] = ts
                p["primeiro_texto"] = (m.get("text") or "").replace("\n", " ")[:160]
            if p["ultima"] is None or ts > p["ultima"]:
                p["ultima"] = ts
            if not p["nome"]:
                p["nome"] = (m.get("push_name") or "").strip()
        else:
            p["saida"] += 1
    # Quem só recebeu e nunca escreveu não é contato nosso: é disparo.
    return {k: v for k, v in por_pessoa.items() if v["entrada"] > 0}


def agenda_por_telefone(desde):
    """telefone -> (primeira_data_agendada, compareceu_alguma_vez).

    ⛔ Até HOJE+150 dias. Quem escreveu em outubro e marcou para fevereiro não
    pode contar como perdido — seria o erro que faz a taxa de conversão
    parecer pior do que é.
    """
    fim = (date.today() + timedelta(days=150)).isoformat()
    marcado, veio, cache = {}, set(), {}
    for ev in cnn.agenda(desde, fim):
        k = chave(ev.get("telefoneCelularPaciente"))
        if not k:
            pid = ev.get("idPaciente")
            if pid in cache:
                k = cache[pid]
            elif pid:
                try:
                    c = cnn.paciente(pid)
                    k = chave((c.get("contato") or {}).get("telefoneCelular"))
                except Exception:
                    k = None
                cache[pid] = k
        if not k:
            continue
        d = ev.get("data") or ""
        if k not in marcado or d < marcado[k]:
            marcado[k] = d
        if cnn.compareceu(ev):
            veio.add(k)
    return marcado, veio


def suspeita_de(nome, entrada, excluidos, k, agendou):
    """A lista explícita manda; o resto é palpite, e palpite tem contraprova.

    ⛔ QUEM AGENDOU É LEAD, PONTO. Sem esta primeira linha o heurístico de
    volume acusava metade dos pacientes de verdade: na primeira revisão, 17
    dos 40 candidatos a não-lead TINHAM marcado consulta — Bruno, Ulysses,
    Fátima Vaz, Lissiana, e a Priscylla que abre com "A dr atende pela
    Unimed?". Eles conversam muito porque marcar aqui leva 10+ mensagens (ver
    `crm_sinais.py`), que é justamente o que o dado mostrou. Excluí-los
    envenenaria a lista e, pior, sumiria com os convertidos da análise.

    A lista à mão (`crm_nao_lead.json`) é a única que vence isso: se alguém
    marcou consulta E é interno — a própria Marina tem cadastro —, quem decide
    é gente.
    """
    if k in excluidos:
        return "sim", "lista crm_nao_lead"
    if agendou:
        return "nao", ""
    if nome and PISTAS_ORG.search(nome):
        return "sim", "nome parece organização"
    if entrada >= MUITAS_MENSAGENS:
        return "sim", "%d mensagens (fornecedor/interno?)" % entrada
    return "nao", ""


def main():
    desde = "2026-10-01"
    if "--desde" in sys.argv:
        desde = sys.argv[sys.argv.index("--desde") + 1]
    so_resumo = "--resumo" in sys.argv

    pessoas = conversas(desde)
    marcado, veio = agenda_por_telefone(desde)
    excluidos = le_nao_lead()

    linhas = []
    for k, p in pessoas.items():
        quando = marcado.get(k)
        susp, motivo = suspeita_de(p["nome"], p["entrada"], excluidos, k,
                                    bool(quando))
        dias_ate = ""
        if quando and p["primeira"]:
            try:
                dias_ate = (date.fromisoformat(quando)
                            - date.fromisoformat(p["primeira"][:10])).days
            except Exception:
                dias_ate = ""
        linhas.append({
            "telefone": k,
            "nome": p["nome"],
            "primeiro_contato": (p["primeira"] or "")[:10],
            "ultimo_contato": (p["ultima"] or "")[:10],
            "dias_ativos": len(p["dias"]),
            "msgs_recebidas": p["entrada"],
            "msgs_enviadas": p["saida"],
            "respondido": "sim" if p["saida"] else "nao",
            "agendou": "sim" if quando else "nao",
            "data_agendada": quando or "",
            "compareceu": "sim" if k in veio else "nao",
            "dias_ate_agendar": dias_ate,
            "suspeita_nao_lead": susp,
            "motivo_suspeita": motivo,
            "primeira_mensagem": p["primeiro_texto"],
        })
    linhas.sort(key=lambda r: r["primeiro_contato"])

    if not so_resumo:
        with SAIDA.open("w", newline="", encoding="utf-8") as f:
            w = csv.DictWriter(f, fieldnames=list(linhas[0].keys()))
            w.writeheader()
            w.writerows(linhas)

    leads = [r for r in linhas if r["suspeita_nao_lead"] == "nao"]
    ag = [r for r in leads if r["agendou"] == "sim"]
    cp = [r for r in leads if r["compareceu"] == "sim"]
    perdidos = [r for r in leads if r["agendou"] == "nao"]
    longos = [r for r in perdidos if r["msgs_recebidas"] >= 5]
    mudos = [r for r in perdidos if r["respondido"] == "nao"]

    pct = lambda n: (100.0 * n / len(leads)) if leads else 0
    print("=== INTERESSE NO WHATSAPP — desde %s ===" % desde)
    print("  contatos .................... %4d" % len(linhas))
    print("  descartados como não-lead ... %4d" % (len(linhas) - len(leads)))
    print("  LEADS ....................... %4d" % len(leads))
    print()
    print("  agendaram ................... %4d  (%.0f%%)" % (len(ag), pct(len(ag))))
    print("  compareceram ................ %4d  (%.0f%%)" % (len(cp), pct(len(cp))))
    print("  nunca agendaram ............. %4d  (%.0f%%)" % (len(perdidos), pct(len(perdidos))))
    print()
    print("  dos perdidos:")
    # ⚠️ NÃO chamar isto de "atendimento desperdiçado". Eu chamei, e estava
    # errado: 65 dos 88 que marcaram na primeira medição precisaram de 10+
    # mensagens. Conversa longa é o que CONVERTER se parece aqui, então o
    # número abaixo é contexto, não diagnóstico. Ver `crm_sinais.py`.
    print("    conversa de 5+ mensagens .. %4d   (marcar também leva 10+ msgs)" % len(longos))
    print("    NUNCA foram respondidos ... %4d   <- perda que é nossa, não deles" % len(mudos))
    if ag:
        ds = sorted(r["dias_ate_agendar"] for r in ag if r["dias_ate_agendar"] != "")
        if ds:
            print()
            print("  dias entre escrever e marcar: mediana %d, máximo %d" %
                  (ds[len(ds)//2], ds[-1]))
    if not so_resumo:
        print()
        print("  CSV: %s (%d linhas)" % (SAIDA, len(linhas)))


main()
