#!/usr/bin/env python3
"""O que, nas primeiras falas, separa quem marca de quem some.

Roda sobre o `crm_interesse.csv` (ver `crm_tabela.py`) e o histórico do SLA.

⛔ POR QUE NÃO USA O CLASSIFICADOR DE 74 INTENÇÕES. A pergunta aqui é de
separação entre dois grupos, não de escolha de resposta. Incidência de termo
responde isso com zero chamada de modelo, é reproduzível e é auditável — dá
para ler o regex e discordar dele. O classificador entraria se a gente
precisasse ROTULAR cada conversa, que é outro problema.

⛔ O TESTE DE VIÉS É A PARTE QUE IMPORTA, e sem ele o resultado seria lixo.
"Unimed" aparece em 41% das conversas de quem marcou — mas a recepção PERGUNTA
o convênio durante o agendamento, então o termo podia estar aparecendo porque
a pessoa marcou, não antes. Por isso tudo é medido duas vezes: nas três
primeiras falas do PACIENTE (antes de a clínica conduzir) e na conversa
inteira. Só vale o que sobrevive às três primeiras.

Resultado em 01/10–09/12/2026, 88 que marcaram contra 484 que não (3 falas):

    menciona Unimed ....... MARCOU 16%  PERDEU 4%   4,5x
    pergunta o preço ...... MARCOU  0%  PERDEU 8%   nenhum dos 88
    outro convênio ........ MARCOU  3%  PERDEU 8%   0,4x

⚠️ "achou caro" dava 5,5x na conversa inteira e foi DESCARTADO: n=3 contra
n=3. Razão grande sobre números pequenos não é achado, é ruído — e era o tipo
de linha que eu teria reportado como descoberta se não olhasse o n.

⚠️ E isto é correlação. "Pergunta preço não marca" não quer dizer que responder
o preço cause a perda — pode ser que quem pergunta preço já venha decidindo por
preço. O que o dado autoriza a dizer é que o sinal aparece CEDO e é forte.
"""

import csv
import json
import re
import sys
from pathlib import Path

GRUPO = Path("/workspace/group")
SLA = GRUPO / "atendimento_sla.jsonl"
CSV = GRUPO / "crm_interesse.csv"

# ⚠️ Mínimo de ocorrências para a razão ser reportada. Abaixo disso a linha sai
# marcada como ruído em vez de virar conclusão.
N_MINIMO = 8

TERMOS = {
    "menciona Unimed": r"\bunimed\b",
    "pergunta o preço": r"(qual.{0,12}(valor|custo|pre[çc]o)|quanto.{0,8}"
                        r"(custa|fica|é|e )|valor da consulta|valor da cirurgia)",
    "outro convênio": r"\b(iapep|iaspi|plamta|ipmt|plante|cassi|hapvida|"
                      r"intermed|humana|bradesco|amil|sulamerica|geap|postal)\b",
    "diz particular": r"\bparticular\b",
    "cirurgia refrativa": r"(refrativa|miopia|astigmatismo|lasik|prk|"
                          r"parar de usar [óo]culos)",
    "catarata": r"\bcatarata\b",
}


def chave(tel):
    d = "".join(c for c in str(tel or "") if c.isdigit())
    if len(d) < 10:
        return None
    if not d.startswith("55"):
        d = "55" + d
    return "55" + d[2:4] + d[-8:]


def falas_do_paciente():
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
    return {k: [t for _, t in sorted(v)] for k, v in por.items()}


def main():
    falas = falas_do_paciente()
    rs = [r for r in csv.DictReader(CSV.open(encoding="utf-8"))
          if r["suspeita_nao_lead"] == "nao"]
    marcou = [r for r in rs if r["agendou"] == "sim"]
    perdeu = [r for r in rs if r["agendou"] == "nao"]
    if not marcou or not perdeu:
        print("Sem os dois grupos, não há o que comparar.")
        return

    for n, rotulo in ((3, "PRIMEIRAS 3 FALAS DO PACIENTE"), (999, "CONVERSA INTEIRA")):
        print("=== %s ===  (marcaram %d, perderam %d)"
              % (rotulo, len(marcou), len(perdeu)))
        for nome, pat in TERMOS.items():
            rx = re.compile(pat, re.I)
            def conta(grupo):
                return sum(1 for r in grupo
                           if rx.search(" ".join(falas.get(r["telefone"], [])[:n])))
            a, b = conta(marcou), conta(perdeu)
            pa, pb = 100.0 * a / len(marcou), 100.0 * b / len(perdeu)
            if a + b < N_MINIMO:
                veredito = "ruído (n=%d)" % (a + b)
            elif b == 0:
                veredito = "só em quem marcou"
            elif a == 0:
                veredito = "NENHUM dos que marcaram"
            else:
                veredito = "%.1fx" % (pa / pb)
            print("  %-20s marcou %3.0f%% (%2d)   perdeu %3.0f%% (%3d)   %s"
                  % (nome, pa, a, pb, b, veredito))
        print()


main()
