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
# ⚠️ Arquivo SEPARADO do `crm_interesse.csv` de propósito, e com nome que diz
# a diferença: aquele é a base inteira (601 pessoas, desde 01/10), este é a
# fila de trabalho da semana (~41). Confundir os dois foi exatamente o que
# aconteceu quando a fila só existia como saída de terminal.
SAIDA = GRUPO / "crm_fila_viva.csv"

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


# Nomes da própria clínica, que aparecem na fala do paciente e NÃO são ele.
DA_CASA = re.compile(r"marina|costa|bruna|l[ií]dia|caio|doutora", re.I)

# ⛔ Palavras que NÃO fazem parte de nome e quebram a busca se entrarem junto.
# Saíram de casos reais: "Pedro Paulo de Souza Filho Convênio" não acha
# ninguém no CNN por causa do "Convênio" grudado no fim.
RUIDO = {
    "bom", "boa", "dia", "tarde", "noite", "ola", "olá", "oi", "oii", "obrigado",
    "obrigada", "nome", "idade", "anos", "ano", "convenio", "convênio", "plano",
    "particular", "unimed", "iapep", "iaspi", "ipmt", "cassi", "hapvida",
    "consulta", "retorno", "cirurgia", "marcar", "agendar", "gostaria", "quero",
    "para", "com", "sou", "aqui", "tudo", "bem", "por", "favor", "dra", "dr",
    "doutora", "sim", "nao", "não", "manha", "manhã", "qual", "valor", "preco",
    "preço", "custa", "quanto", "informacoes", "informações", "sobre", "isso",
    "posso", "mais", "ter", "um", "uma", "me", "eu", "ja", "já", "ai", "aí",
    "se", "ou", "no", "na", "em", "ao", "as", "os",
    # ⚠️ "meu"/"minha" sem isto produziam o candidato "meu filho" — e "Filho"
    # É parte de nome de verdade ("Pedro Paulo de Souza Filho"), então o que
    # entra na lista é o possessivo, não o substantivo.
    "meu", "minha", "seu", "sua", "saber", "esposa", "marido", "mae", "mãe",
    "pai", "neta", "neto", "sogro", "sogra",
}
# ⚠️ {2,} e não {3,}: com 3 as ligações "de/da/do" não entravam no fluxo, e
# "Pedro Paulo de Souza Filho" virava "Pedro Paulo Souza Filho" — string que o
# `nomeContem` do CNN não acha, porque lá o nome está com o "DE".
PALAVRA = re.compile(r"[A-Za-zÀ-ÿ]{2,}")
LIGACAO = {"de", "da", "do", "dos", "das", "e"}


def nomes_candidatos(texto):
    """Sequências de 2+ palavras que podem ser nome de gente.

    ⛔ NÃO exige inicial maiúscula. Exigia, e perdia "Joao pedro 22 anos" —
    muita gente digita o próprio nome em minúsculo. Também corta nas palavras
    de RUIDO, senão a sequência atravessa o rótulo seguinte do formulário.
    """
    achados, atual = [], []
    for w in PALAVRA.findall(texto or ""):
        b = w.lower()
        if b in RUIDO:
            if len(atual) >= 2:
                achados.append(" ".join(atual))
            atual = []
        elif b in LIGACAO:
            if atual:
                atual.append(w)
        else:
            atual.append(w)
    if len(atual) >= 2:
        achados.append(" ".join(atual))
    # tira ligação sobrando na ponta e descarta o que sobrou curto demais
    limpos = []
    for a in achados:
        ps = a.split()
        while ps and ps[-1].lower() in LIGACAO:
            ps.pop()
        if len(ps) >= 2 and not DA_CASA.search(" ".join(ps)):
            limpos.append(" ".join(ps))
    return limpos


def ja_e_paciente_com_agenda(abertura):
    """O paciente que escreve de OUTRO número do que tem cadastrado.

    ⛔ POR QUE ISTO EXISTE. O cruzamento da tabela é por TELEFONE e erra quando
    a pessoa marca por um número e escreve por outro. Medido em 09/12/2026:
    "Pedro Paulo de Souza Filho" (consulta 04/12 FINALIZADO) e "João Pedro de
    Araújo Silva" (4 consultas) estavam na fila como se nunca tivessem
    marcado. O João Pedro está DUAS VEZES na base — convertido por um número,
    perdido pelo outro.

    ⛔ E POR QUE NÃO POR SEMELHANÇA DE NOME, que foi minha primeira tentativa:
    casar tokens contra a lista de quem agendou deu 50% de precisão e, pior,
    errou nos dois sentidos — marcou a "Vanessa" porque a mensagem DELA cita
    "Dr Marina Costa" (o nome da médica!) e não pegou nenhum dos dois casos
    reais. Aqui é consulta exata ao CNN pelo nome que a pessoa digitou, e só
    vale se aquele paciente TIVER agendamento.

    Devolve o nome do cadastro, ou None. É aviso para humano conferir, nunca
    motivo para tirar alguém da fila: tirar um lead de verdade custa mais do
    que deixar um já-paciente a mais na lista.
    """
    try:
        import cnn
    except Exception:
        return None
    for achado in nomes_candidatos(abertura)[:3]:
        try:
            lista = (cnn.pega("/paciente/lista", nomeContem=achado,
                              registrosPorPagina=3).get("lista") or [])
        except Exception:
            continue
        for p in lista[:2]:
            pid = p.get("id")
            if not pid:
                continue
            try:
                ev = cnn.agenda((date.today() - timedelta(days=120)).isoformat(),
                                (date.today() + timedelta(days=150)).isoformat(),
                                codigoPaciente=pid)
            except Exception:
                continue
            if ev:
                return p.get("nome") or achado
    return None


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
        if "--rapido" not in sys.argv:
            outro = ja_e_paciente_com_agenda(abertura)
            if outro:
                marcas.append("⚠️ JÁ É PACIENTE (%s) — outro telefone" % outro.title())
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
    if "--csv" in sys.argv:
        with SAIDA.open("w", newline="", encoding="utf-8") as f:
            w = csv.writer(f)
            w.writerow(["dias_sem_contato", "nome", "telefone", "msgs_recebidas",
                        "respondido", "ultimo_contato", "sinais", "o_que_pediu"])
            for atras, r, marcas in linhas:
                pedido = re.sub(r"\s+", " ",
                                " ".join(falas.get(r["telefone"], [])))[:300]
                w.writerow([atras, r["nome"], r["telefone"], r["msgs_recebidas"],
                            r["respondido"], r["ultimo_contato"],
                            " · ".join(marcas), pedido])
        print("    CSV da fila: %s (%d linhas)" % (SAIDA, len(linhas)))
        print()

    com_unimed = sum(1 for _, _, m in linhas if "UNIMED" in m)
    por_preco = sum(1 for _, _, m in linhas if "abriu por preço" in m)
    sem_resp = sum(1 for _, _, m in linhas if "⚠️ SEM RESPOSTA" in m)
    print("    com Unimed na abertura: %d  (marcam 4,3x mais)" % com_unimed)
    print("    abriram por preço: %d  (nenhum dos 105 que marcaram abriu assim)" % por_preco)
    if sem_resp:
        print("    SEM NENHUMA RESPOSTA DA CLÍNICA: %d" % sem_resp)


main()
