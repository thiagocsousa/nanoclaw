#!/usr/bin/env python3
"""A fila viva: quem escreveu nos últimos dias e ainda não marcou.

Roda sobre o `crm_interesse.csv` (ver `crm_tabela.py`). O histórico inteiro são
479 pessoas que nunca marcaram — isso é base de análise, não fila de trabalho.
Fila é o que dá para tratar nesta semana.

⛔ A JANELA PADRÃO É 7 DIAS E ISSO TEM UM PROBLEMA CONHECIDO: a mediana entre
escrever e marcar é 7 dias, e o máximo medido foi 62. Então quem cai fora da
janela não é necessariamente perdido — ainda pode voltar sozinho. A fila existe
para priorizar o esforço de hoje, NÃO para declarar morto quem saiu dela. Por
isso o resumo diz quantos saíram da janela em vez de deixá-los sumir calado.

⚠️ OS SINAIS SÃO CORRELAÇÃO, e aparecem como marca, não como nota. Medido em
584 leads (`crm_sinais.py`): quem menciona Unimed nas três primeiras falas
marca 4,3x mais; dos 105 que marcaram, NENHUM abriu perguntando o preço. Isso
ajuda a escolher por onde começar o dia — não autoriza ninguém a desistir de um
lead porque o script botou uma seta para baixo.
"""

import csv
import json
import re
import sys
from datetime import date, datetime, timedelta
from pathlib import Path

GRUPO = Path("/workspace/group")
CSV = GRUPO / "crm_interesse.csv"
SLA = GRUPO / "atendimento_sla.jsonl"

DIAS = 7

UNIMED = re.compile(r"\bunimed\b", re.I)
PRECO = re.compile(r"(qual.{0,12}(valor|custo|pre[çc]o)|quanto.{0,8}"
                   r"(custa|fica|é|e )|valor da consulta|valor da cirurgia)", re.I)
OUTRO_CONV = re.compile(r"\b(iapep|iaspi|plamta|ipmt|plante|cassi|hapvida|"
                        r"intermed|humana|bradesco|amil|sulamerica|geap|postal)\b", re.I)


def chave(tel):
    d = "".join(c for c in str(tel or "") if c.isdigit())
    if len(d) < 10:
        return None
    if not d.startswith("55"):
        d = "55" + d
    return "55" + d[2:4] + d[-8:]


def primeiras_falas():
    por = {}
    for linha in SLA.open(encoding="utf-8"):
        try:
            m = json.loads(linha)
        except Exception:
            continue
        if m.get("direction") != "in":
            continue
        k = chave(m.get("phone") or (m.get("jid") or "").split("@")[0])
        t = (m.get("text") or "").strip()
        if k and t:
            por.setdefault(k, []).append((m["timestamp"], t))
    return {k: [t for _, t in sorted(v)][:3] for k, v in por.items()}


def main():
    dias = DIAS
    if "--dias" in sys.argv:
        dias = int(sys.argv[sys.argv.index("--dias") + 1])
    corte = (date.today() - timedelta(days=dias)).isoformat()

    falas = primeiras_falas()
    rs = [r for r in csv.DictReader(CSV.open(encoding="utf-8"))
          if r["suspeita_nao_lead"] == "nao" and r["agendou"] == "nao"]
    vivos = [r for r in rs if r["ultimo_contato"] >= corte]
    frios = len(rs) - len(vivos)

    hoje = date.today()
    linhas = []
    for r in vivos:
        abertura = " ".join(falas.get(r["telefone"], []))
        marcas = []
        if UNIMED.search(abertura):
            marcas.append("UNIMED")
        if OUTRO_CONV.search(abertura):
            marcas.append("outro conv.")
        if PRECO.search(abertura):
            marcas.append("abriu por preço")
        if r["respondido"] == "nao":
            marcas.append("⚠️ SEM RESPOSTA")
        try:
            atras = (hoje - date.fromisoformat(r["ultimo_contato"])).days
        except Exception:
            atras = 99
        linhas.append((atras, r, marcas))
    linhas.sort(key=lambda x: (x[0], -int(x[1]["msgs_recebidas"])))

    print("=== FILA VIVA — escreveram nos últimos %d dias e não marcaram ===" % dias)
    print("    %d na fila   (%d escreveram antes disso e seguem sem marcar)" %
          (len(linhas), frios))
    print()
    if not linhas:
        print("    (ninguém)")
        return
    print("    %-3s %-22s %4s %-5s %s" % ("há", "quem", "msgs", "resp", "sinais / o que pediu"))
    for atras, r, marcas in linhas:
        pedido = " ".join(falas.get(r["telefone"], []))
        pedido = re.sub(r"\s+", " ", pedido)[:52]
        print("    %2dd %-22s %4s %-5s %s" % (
            atras, (r["nome"] or "(sem nome)")[:22], r["msgs_recebidas"],
            r["respondido"], (" · ".join(marcas) + " | " if marcas else "") + pedido))
    print()
    com_unimed = sum(1 for _, _, m in linhas if "UNIMED" in m)
    por_preco = sum(1 for _, _, m in linhas if "abriu por preço" in m)
    sem_resp = sum(1 for _, _, m in linhas if "⚠️ SEM RESPOSTA" in m)
    print("    com Unimed na abertura: %d  (marcam 4,3x mais)" % com_unimed)
    print("    abriram por preço: %d  (nenhum dos 105 que marcaram abriu assim)" % por_preco)
    if sem_resp:
        print("    SEM NENHUMA RESPOSTA DA CLÍNICA: %d" % sem_resp)


main()
