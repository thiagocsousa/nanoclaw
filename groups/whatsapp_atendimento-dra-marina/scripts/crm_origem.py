#!/usr/bin/env python3
"""De ONDE o lead veio, lido pela frase com que ele abriu a conversa.

⛔ POR QUE A FRASE SERVE DE ORIGEM. Link `wa.me/...?text=...` (é o que o
Google Ads usa) e o botão "Enviar mensagem" do Instagram/Facebook chegam com a
primeira mensagem JÁ
ESCRITA. A pessoa só aperta enviar. Então a frase de abertura é, de fato, a
assinatura do lugar de onde ela clicou — de graça, retroativo, sem instrumentar
nada.

Medido em 10/12/2026 sobre 01/10–10/12: 213 pessoas abriram com a CTA da Meta e
3% agendaram, contra 40–60% de quem digitou a própria saudação. 39% do volume
entra por um funil de 3%.

⛔ O LIMITE, E ELE É SÉRIO: a frase identifica o MECANISMO, não a rede. "Olá!
Posso ter mais informações sobre isso?" é o texto que a Meta pré-preenche no
botão de post E de anúncio — junta Instagram orgânico, Instagram pago e
Facebook num balde só. Para separar de verdade é preciso um `?text=` distinto
por colocação (bio, story, cada anúncio, Google Meu Negócio, site). Esta tabela
mede o que existe hoje; ela não inventa uma separação que o dado não tem.

⚠️ BUCKET POR FRASE EXATA, NÃO POR FREQUÊNCIA. A primeira versão agrupava
"frase que repete 3 vezes ou mais" e isso varria "Bom dia" (22), "Boa tarde"
(20) e "Oi" (5) para dentro de "assinatura de link" — saudação humana comum,
não texto pré-preenchido. O título inteiro (3% contra 40%) depende dessa
divisão estar certa, então ela é feita contra as frases conhecidas, uma a uma.

⚠️ O BUCKET "DIGITOU" NÃO É SÓ LEAD NOVO: ali entra paciente antigo voltando,
confirmação de consulta, pergunta de resultado. A comparação é injusta a favor
dele. A diferença é grande demais para ser só isso, mas não é limpa — e o
aviso sai no relatório, não só aqui, porque quem lê o número não leu o
cabeçalho.

O status de agendamento NÃO é recalculado aqui: sai do `crm_interesse.csv` que
o `crm_tabela.py` produz, que já embute a janela de HOJE+150 dias e a curadoria
de não-lead. Em troca, o CSV é um retrato — e a idade dele aparece no
relatório, com a contagem de quem escreveu depois e ficou sem status.

Uso:
    python3 crm_origem.py              # a tabela
    python3 crm_origem.py --semana     # a mesma coisa, semana a semana
    python3 crm_origem.py --csv        # uma linha por pessoa, para revisar
    python3 crm_origem.py --desde 2026-11-01
"""
import csv
import json
import re
import sys
import time
from collections import defaultdict
from datetime import date, datetime
from pathlib import Path

GRUPO = Path("/workspace/group")
SLA = GRUPO / "atendimento_sla.jsonl"
TABELA = GRUPO / "crm_interesse.csv"
REFERRALS = GRUPO / "ad_referrals.jsonl"
SAIDA = GRUPO / "crm_origem.csv"


def chave(tel):
    """55 + DDD + 8 últimos. Faz 12 e 13 dígitos do mesmo celular baterem.

    ⚠️ QUARTA CÓPIA, de propósito. É idêntica à de `crm_tabela.py`,
    `crm_fila.py` e `crm_sinais.py`, e `src/crm-chave-copias.test.ts` cobra que
    continuem iguais. Um módulo novo que só este script importasse daria quatro
    definições onde havia três — e o risco real não é a cópia, é uma delas
    divergir. Não "melhore" para comparar o número inteiro: metade dos
    cadastros tem o 9º dígito e metade não, e comparar string crua racha a
    mesma pessoa em duas linhas.
    """
    d = "".join(c for c in str(tel or "") if c.isdigit())
    if len(d) < 10:
        return None
    if not d.startswith("55"):
        d = "55" + d
    return "55" + d[2:4] + d[-8:]


def normaliza(texto):
    """Espaço colapsado. NÃO mexe em acento nem em caixa: a frase
    pré-preenchida chega sempre igual, e normalizar demais aproximaria textos
    que são de origens diferentes."""
    return re.sub(r"\s+", " ", (texto or "")).strip()


# As frases que o próprio WhatsApp/Meta preenche. Cada entrada é
# (frase exata, rótulo, de onde vem).
#
# ⚠️ Lista FECHADA e conferida à mão. Uma frase nova aparecendo nas redes não
# entra aqui sozinha — ela cai em "outra abertura", que é o lugar honesto para
# o que ninguém classificou ainda. Por isso o relatório mostra as aberturas
# mais comuns que sobraram: é de lá que sai a próxima linha desta tabela.
PRE_PREENCHIDAS = [
    ("Olá! Posso ter mais informações sobre isso?",
     "Olá! Posso ter mais informações sobre ",
     'CTA da Meta ("Enviar mensagem" em post/anúncio)'),
    # ⚠️ O QUE É ESTA "VARIANTE": não se sabe, e com 2 pessoas o dado não tem
    # como dizer. "saber/isto" em vez de "ter/isso" é a cara de outra tabela de
    # strings da própria Meta — superfície diferente, build de app diferente ou
    # locale pt-PT em vez de pt-BR —, mas isso é hipótese, não medição. O que o
    # dado DESCARTA: não é colocação ativa. Duas pessoas em dois meses, 03/11 e
    # 12/11, nada antes e nada depois. Quem resolver isto é o
    # `ad_referrals.jsonl`, se a próxima chegada trouxer `contextInfo`.
    ("Olá! Posso saber mais informações sobre isto?",
     "Olá! Posso saber mais informações sobre ",
     "CTA da Meta? (2 pessoas, origem NÃO confirmada)"),
    # ⛔ GOOGLE ADS, dito pelo Thiago em 10/12/2026. O dado só sustentava
    # "é pré-preenchida" (39 repetições idênticas); o perfil medido — 06/10 a
    # 09/12, 24 dias distintos, ~0,6/dia, sem pico — batia com colocação
    # permanente, e era até onde a medição ia.
    #
    # ⛔ A CONSEQUÊNCIA IMPORTANTE: tráfego de Google Ads NUNCA vai aparecer no
    # `ad_referrals.jsonl`. Click-to-WhatsApp é produto da Meta; anúncio do
    # Google manda para uma URL `wa.me`, que não carrega metadado de referral
    # nenhum. Então, para o Google, ESTA FRASE É O ÚNICO INSTRUMENTO — não é
    # paliativo até a captura funcionar, é definitivo.
    #
    # Daí a disciplina do `?text=` valer mais para o Google que para a Meta:
    # uma frase distinta por campanha ou grupo de anúncios é o único jeito de
    # dividir o tráfego pago do Google por dentro.
    ("Olá! Quero marcar minha consulta!",
     "Olá! Quero marcar ",
     "Google Ads (tráfego PAGO)"),
    # ⛔ DUAS COLOCAÇÕES NOVAS, publicadas em 14/12/2026, cada uma com a SUA
    # frase. É a primeira vez que a origem é separável por desenho e não por
    # acaso: até aqui a CTA da Meta juntava Instagram orgânico, Instagram pago
    # e Facebook num balde só, porque a frase era a mesma para todos.
    #
    # ⚠️ Vão aparecer com ZERO por alguns dias, e isso é o esperado — ninguém
    # clicou ainda. Zero aqui não é defeito do classificador.
    #
    # ⚠️ As duas começam igual ("Olá! Gostaria de a..."), então os prefixos
    # divergem no verbo: `agendar` contra `avaliar`. Prefixo curto demais
    # mandaria uma para o balde da outra.
    ("Olá! Gostaria de agendar uma avaliação para cirurgia refrativa com a "
     "Dra. Marina",
     "Olá! Gostaria de agendar uma avaliação para cirurgia refrativa",
     "post: cirurgia refrativa (14/12)"),
    ("Olá! Gostaria de avaliar as possibilidades de independência dos óculos.",
     "Olá! Gostaria de avaliar as possibilidades de independência",
     "post: independência dos óculos após os 40 (14/12)"),
    # ⛔ O SITE, registrado em 21/12/2026. Não é campanha de post: é o botão de
    # WhatsApp do site da clínica, com `?text=` próprio.
    #
    # Como eu soube que é link e não gente digitando: 5 ocorrências BYTE A BYTE
    # idênticas, acento por acento, ponto final incluído. Texto que cinco
    # pessoas diferentes digitam nunca sai igual.
    #
    # ⚠️ O prefixo para antes de "e gostaria de agendar": é "Conheci a Dra.
    # Marina Costa pelo site" que ninguém escreve à mão, e é o trecho que
    # sobrevive se alguém completar a frase antes de enviar — como quatro
    # pessoas já fizeram com a frase da Meta (ver o comentário mais abaixo).
    #
    # ⚠️ O INSTAGRAM FICOU DE FORA, de propósito. "Olá, vim pelo Instagram e..."
    # aparece com TRÊS finais diferentes ("quero agendar", "quero saber o
    # valor", "gostaria de mais informações"), então não é uma frase só — ou são
    # vários `?text=` por colocação, ou é gente escrevendo. E o balde tem lixo
    # dentro: uma das mensagens é spam vendendo site PARA a clínica, outra
    # parece disparo de outro negócio. Registrar aquilo como origem contaria
    # ruído como lead.
    ("Olá! Conheci a Dra. Marina Costa pelo site e gostaria de agendar uma avaliação.",
     "Olá! Conheci a Dra. Marina Costa pelo site",
     "site: home, avaliação"),
    # ⛔ AS OUTRAS CINCO DO SITE, lidas de marinacostaoftalmo.com.br em
    # 21/12/2026. Todas em ZERO hoje — ninguém clicou ainda — e é por isso que
    # entram agora: sem elas, a primeira chegada cai calada em "outra abertura".
    #
    # ⚠️ A home diz "Dra. Marina COSTA" num botão e "Dra. Marina" nos outros
    # três. Mesma página, prefixos diferentes. Não é escolha: é inconsistência do
    # site, e aqui ela vira duas famílias de prefixo.
    ("Olá! Conheci a Dra. Marina pelo site e gostaria de agendar uma avaliação para pterígio.",
     "Olá! Conheci a Dra. Marina pelo site e gostaria de agendar uma avaliação para pterígio",
     "site: home, pterígio"),
    ("Olá! Conheci a Dra. Marina pelo site e gostaria de agendar uma consulta oftalmológica.",
     "Olá! Conheci a Dra. Marina pelo site e gostaria de agendar uma consulta oftalmológica",
     "site: home, consulta"),
    ("Olá! Conheci a Dra. Marina pelo site e gostaria de informações sobre os tratamentos para vista cansada.",
     "Olá! Conheci a Dra. Marina pelo site e gostaria de informações sobre os tratamentos para vista cansada",
     "site: home, vista cansada"),
    # ⛔ ORDEM IMPORTA DAQUI PARA BAIXO. A frase da página de REFRATIVA é
    # "Olá, vim pelo site e gostaria de agendar uma avaliação." — que é PREFIXO
    # da de catarata, "...uma avaliação de catarata.". A frase exata casa em
    # `MAPA_PRE` antes de chegar aqui, mas quem EDITAR a mensagem cai em
    # `PREFIXOS`, e aí a genérica engoliria a catarata. Específica primeiro, pela
    # mesma razão do IPMT antes do IASPI.
    ("Olá, vim pelo site e gostaria de agendar uma avaliação de catarata.",
     "Olá, vim pelo site e gostaria de agendar uma avaliação de catarata",
     "site: página catarata"),
    # ⚠️ A página de REFRATIVA não diz refrativa. O texto dela é genérico, igual
    # ao de quem só quer "uma avaliação" — então o lead da página onde a intenção
    # MAIS importa chega sem intenção nenhuma. É conserto no site, não aqui.
    ("Olá, vim pelo site e gostaria de agendar uma avaliação.",
     "Olá, vim pelo site e gostaria de agendar uma avaliação",
     "site: página refrativa (texto genérico)"),
]
MAPA_PRE = {f: r for f, _, r in PRE_PREENCHIDAS}

# ⛔ O TEXTO PRÉ-PREENCHIDO É EDITÁVEL, e eu só descobri ao investigar a
# variante (10/12/2026). Quatro pessoas apagaram ou completaram a frase antes
# de enviar:
#
#   "Olá! Posso ter mais informações sobre isso?qual o endereço?"
#   "Olá! Posso ter mais informações sobre a cirurgia para para de usar óculos"
#   "Olá! Posso ter mais informações sobre isso? qual valor da avaliação"
#   "Olá! Posso ter mais informações sobre isso? Estou muito curioso sobre ..."
#
# Elas vinham do MESMO anúncio e caíam em "outra abertura", o que subcontava a
# Meta. Por isso o casamento por PREFIXO estável — o trecho que o remetente não
# tem motivo para digitar à mão.
#
# ⚠️ Linha SEPARADA, não somada à de cima, e de propósito: quem se deu o
# trabalho de completar a pergunta demonstrou intenção que quem só apertou
# enviar não demonstrou. Com 4 pessoas não se conclui nada; o instrumento
# existe para quando houver 40.
PREFIXOS = [(pre, rot) for _, pre, rot in PRE_PREENCHIDAS]

# Saudação que uma PESSOA digita. Tem de ser a mensagem quase inteira — "bom
# dia, queria saber o valor" NÃO é saudação, é pergunta de preço, e tem de cair
# em "outra abertura".
#
# ⚠️ A primeira versão exigia uma palavra só e mandava saudação COMPOSTA para
# "outra abertura": "Olá bom dia" (3), "Boa tarde, tudo bem?" (2) e "Oi boa
# tarde" (2) apareceram na lista de "candidatas a frase de link" da primeira
# rodada — 7 pessoas classificadas como padrão desconhecido quando são o
# contrário, gente digitando. Sete em 595 não muda a conclusão, mas é erro no
# instrumento e some de graça: a abertura pode empilhar um cumprimento, outro
# e um "tudo bem", e continua não dizendo nada além de olá.
SAUDACAO = re.compile(
    r"^(oi+|ol[áa]+|opa|e?\s*a[ií]|bo[am]\s*(dia|tarde|noite)|boa|sim|n[ãa]o"
    r"|tudo\s*(bem|bom)|como\s*vai)"
    r"([\s,!.?]+(oi+|ol[áa]+|bo[am]\s*(dia|tarde|noite)|tudo\s*(bem|bom)"
    r"|como\s*vai))*"
    r"[\s!.,?❤️🙏😊👍]*$", re.I)

# ⛔ Notificação do PRÓPRIO WhatsApp Business, não mensagem de pessoa. Apareceu
# 5 vezes como "primeira mensagem" de 5 contatos na primeira rodada, e um
# funil que conta aviso de plataforma como lead nasce torto.
SISTEMA = re.compile(r"este canal é exclusivo para renovação de ofertas", re.I)


def classifica(texto):
    """(bucket, rótulo) da frase de abertura."""
    t = normaliza(texto)
    if t in MAPA_PRE:
        return "link", MAPA_PRE[t], t
    for prefixo, rotulo in PREFIXOS:
        if t.startswith(prefixo):
            # Sufixo curto: o rótulo tem de caber na coluna, senão o
            # relatório trunca justamente a parte que distingue a linha.
            # A frase mostrada é o PREFIXO, porque o resto varia por pessoa.
            return "link", rotulo + " [editada]", prefixo + "..."
    if SISTEMA.search(t):
        return "sistema", "aviso do WhatsApp Business (não é lead)", ""
    if SAUDACAO.match(t):
        return "digitou", "saudação (oi / bom dia / boa tarde)", ""
    return "outra", t[:70] if t else "(sem texto)", ""


def primeiras_mensagens(desde):
    """telefone -> (timestamp, texto) da PRIMEIRA mensagem que a pessoa mandou."""
    prim = {}
    for linha in SLA.open(encoding="utf-8"):
        try:
            m = json.loads(linha)
        except Exception:
            continue
        if m.get("direction") != "in":
            continue
        ts = m.get("timestamp") or ""
        if ts[:10] < desde:
            continue
        k = chave(m.get("phone") or (m.get("jid") or "").split("@")[0])
        if not k:
            continue
        if k not in prim or ts < prim[k][0]:
            prim[k] = (ts, m.get("text") or "")
    return prim


def status_agendamento():
    """telefone -> 'sim'/'nao', e o conjunto de quem gente marcou como não-lead.

    Devolve ({}, set(), None) se o CSV não existe — a tabela ainda sai, só sem
    a coluna de conversão. Melhor meia tabela que exceção.
    """
    if not TABELA.exists():
        return {}, set(), None
    ag, nao_lead = {}, set()
    with TABELA.open(encoding="utf-8") as f:
        for r in csv.DictReader(f):
            k = chave(r.get("telefone"))
            if not k:
                continue
            if (r.get("suspeita_nao_lead") or "").lower() == "sim":
                nao_lead.add(k)
                continue
            ag[k] = (r.get("agendou") or "nao").lower()
    return ag, nao_lead, TABELA.stat().st_mtime


def referrals_por_telefone():
    """telefone -> atribuição de anúncio, quando houver. Ver `src/ctwa.ts`."""
    if not REFERRALS.exists():
        return {}
    out = {}
    for linha in REFERRALS.open(encoding="utf-8"):
        try:
            r = json.loads(linha)
        except Exception:
            continue
        k = chave(r.get("phone") or (r.get("jid") or "").split("@")[0])
        if k:
            out.setdefault(k, r)
    return out


def idade(mtime):
    if not mtime:
        return "ausente"
    h = (time.time() - mtime) / 3600
    return "há %.0f h" % h if h >= 1 else "há %.0f min" % (h * 60)


def pct(n, tot):
    return "%3.0f%%" % (100.0 * n / tot) if tot else "  -"


def linha_tabela(rotulo, pessoas, agendou, sem_status, largura=58):
    conv = pct(agendou, pessoas - sem_status) if pessoas > sem_status else "  -"
    return "    %-*s %4d  %4d  %s" % (largura, rotulo[:largura], pessoas,
                                      agendou, conv)


def main():
    desde = "2026-10-01"
    if "--desde" in sys.argv:
        desde = sys.argv[sys.argv.index("--desde") + 1]

    prim = primeiras_mensagens(desde)
    ag, nao_lead, mtime = status_agendamento()
    refs = referrals_por_telefone()

    linhas = []
    for k, (ts, texto) in prim.items():
        if k in nao_lead:
            continue
        bucket, rotulo, frase = classifica(texto)
        st = ag.get(k)
        r = refs.get(k, {})
        linhas.append({
            "telefone": k,
            "primeiro_contato": ts[:10],
            "semana": datetime.fromisoformat(
                ts.replace("Z", "+00:00")).strftime("%G-S%V"),
            "bucket": bucket,
            "origem": rotulo,
            "frase": frase,
            "agendou": st or "",
            "sem_status": st is None,
            "primeira_mensagem": normaliza(texto)[:120],
            "ad_source_id": r.get("source_id", ""),
            "ad_source_app": r.get("source_app", ""),
            "utm_source": r.get("utm_source", ""),
        })

    total = len(linhas)
    sem_status_total = sum(1 for r in linhas if r["sem_status"])

    print()
    print("ORIGEM DOS LEADS, PELA FRASE DE ABERTURA")
    print("  janela ..... %s a %s" % (desde, date.today().isoformat()))
    print("  pessoas .... %d (já fora os não-lead revisados por gente)" % total)
    print("  agendamento. crm_interesse.csv, %s" % idade(mtime))
    if sem_status_total:
        # ⛔ Estes NÃO desaparecem da tabela. Some do CSV quem escreveu depois
        # de ele ser gerado; deixar essa gente cair fora em silêncio seria
        # medir o funil de ontem e chamar de hoje.
        print("  ⚠️  %d pessoa(s) escreveram DEPOIS do CSV e estão sem status "
              "de agendamento" % sem_status_total)
        print("      (contam no volume, não contam na conversão; rode "
              "crm_tabela.py para atualizar)")
    print()
    print("    %-58s %4s  %4s  %s" % ("", "gente", "marc", "conv"))

    por_rotulo = defaultdict(lambda: [0, 0, 0])  # pessoas, agendou, sem_status
    for r in linhas:
        c = por_rotulo[(r["bucket"], r["origem"], r["frase"])]
        c[0] += 1
        c[1] += 1 if r["agendou"] == "sim" else 0
        c[2] += 1 if r["sem_status"] else 0

    for bucket, titulo in [
        ("link", "FRASE PRÉ-PREENCHIDA (veio de link ou de botão)"),
        ("digitou", "DIGITOU A PRÓPRIA ABERTURA"),
        ("sistema", "NÃO É LEAD (aviso de plataforma)"),
    ]:
        itens = sorted(((k[1], k[2], v) for k, v in por_rotulo.items()
                        if k[0] == bucket), key=lambda x: -x[2][0])
        if not itens:
            continue
        print("  %s" % titulo)
        for rotulo, frase, (p, a, s) in itens:
            print(linha_tabela(rotulo, p, a, s))
            # ⛔ A FRASE LITERAL, embaixo do rótulo. É a trilha de auditoria da
            # tabela inteira: o rótulo é interpretação (minha, ou do Thiago),
            # a frase é o dado. Sem ela, ninguém consegue conferir se a origem
            # atribuída corresponde ao que a pessoa realmente mandou.
            if frase:
                print('        "%s"' % frase)

    outras = sorted(((k[1], v) for k, v in por_rotulo.items()
                     if k[0] == "outra"), key=lambda x: -x[1][0])
    if outras:
        p = sum(v[0] for _, v in outras)
        a = sum(v[1] for _, v in outras)
        s = sum(v[2] for _, v in outras)
        print("  OUTRA ABERTURA (texto próprio, não classificado)")
        print(linha_tabela("%d aberturas distintas" % len(outras), p, a, s))
        # ⚠️ É daqui que sai a próxima linha de PRE_PREENCHIDAS: uma frase nova
        # posta nas redes aparece primeiro como repetição aqui dentro.
        repetidas = [(r, v) for r, v in outras if v[0] >= 3]
        if repetidas:
            print("      repetem 3x+ (candidatas a frase de link, conferir):")
            for rotulo, (p2, a2, s2) in repetidas[:5]:
                print("        %4dx  %s" % (p2, rotulo))

    print()
    print("  ⚠️  \"DIGITOU\" NÃO É SÓ LEAD NOVO: ali entra paciente antigo")
    print("      voltando, confirmação de consulta e pergunta de resultado.")
    print("      A comparação é injusta a favor dele.")
    print("  ⛔ A frase diz o MECANISMO, não a rede: a CTA da Meta é a mesma")
    print("      para Instagram orgânico, Instagram pago e Facebook. Separar")
    print("      exige um ?text= distinto por colocação.")

    print()
    print("ATRIBUIÇÃO DE ANÚNCIO (ad_referrals.jsonl)")
    if not refs:
        print("  ainda sem dados — a captura foi ligada em 10/12/2026 e só")
        print("  vale para frente. Ver src/ctwa.ts.")
    else:
        com = [r for r in linhas if r["ad_source_id"] or r["utm_source"]]
        print("  %d pessoa(s) com atribuição de verdade" % len(com))
        porad = defaultdict(lambda: [0, 0])
        for r in com:
            k = r["ad_source_id"] or ("utm:" + r["utm_source"])
            porad[k][0] += 1
            porad[k][1] += 1 if r["agendou"] == "sim" else 0
        for k, (p, a) in sorted(porad.items(), key=lambda x: -x[1][0]):
            print("    %-58s %4d  %4d  %s" % (k[:58], p, a, pct(a, p)))

    if "--semana" in sys.argv:
        print()
        print("SEMANA A SEMANA — quanto do volume entra por link")
        print("    %-10s %5s %5s %6s   %s" %
              ("semana", "gente", "link", "%link", "conv link / conv digitou"))
        porsem = defaultdict(lambda: defaultdict(lambda: [0, 0]))
        for r in linhas:
            c = porsem[r["semana"]][r["bucket"]]
            c[0] += 1
            c[1] += 1 if r["agendou"] == "sim" else 0
        for sem in sorted(porsem):
            b = porsem[sem]
            tot = sum(v[0] for v in b.values())
            lk, dg = b.get("link", [0, 0]), b.get("digitou", [0, 0])
            print("    %-10s %5d %5d %6s   %s / %s" %
                  (sem, tot, lk[0], pct(lk[0], tot),
                   pct(lk[1], lk[0]), pct(dg[1], dg[0])))

    if "--csv" in sys.argv:
        linhas.sort(key=lambda r: r["primeiro_contato"])
        with SAIDA.open("w", newline="", encoding="utf-8") as f:
            w = csv.DictWriter(f, fieldnames=list(linhas[0].keys()))
            w.writeheader()
            w.writerows(linhas)
        print()
        print("  CSV: %s (%d linhas)" % (SAIDA, len(linhas)))
    print()


# ⚠️ Guarda de execução: sem ela, importar este módulo RODA o relatório. Caí
# nisso em 14/12/2026 ao tentar conferir a classificação das frases novas — a
# mesma pegadinha de validar o seeder com `import()`.
if __name__ == "__main__":
    main()
