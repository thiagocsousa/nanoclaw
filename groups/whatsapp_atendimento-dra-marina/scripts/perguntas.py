#!/usr/bin/env python3
"""Sobre o que as pessoas falam. Diagnóstico de comunicação, não CRM.

Se 37 pessoas perguntaram o endereço, o endereço não está onde deveria. Se 20
perguntaram se atende Unimed, a bio do Instagram está errada. A ação que este
relatório gera é de graça — mudar uma linha num perfil — e é por isso que ele
paga o custo de existir.

⛔ SÓ LEITURA, sobre o `atendimento_sla.jsonl` que já é capturado. Sem
`chatJid`: fala com o GRUPO.

⚠️ MEDE TEMA MENCIONADO, NÃO "PERGUNTA FEITA", e a diferença é honestidade.
Distinguir pergunta de resposta conversacional por expressão regular não
funciona: "Tarde" e "Manhã" são respostas a *prefere manhã ou tarde?*, e a
primeira versão deste relatório as chamava de perguntas não classificadas.
Uma pessoa entra em todo tema que mencionou.

⚠️ O BALDE "FORA DOS TEMAS" APARECE SEMPRE, com exemplos. Classificador de
intenção envelhece: paciente muda de vocabulário, a clínica muda de serviço.
Número alto ali não é ruído, é a lista do que falta — foi assim que as
assinaturas erradas do `resumo_semanal.py` apareceram.

Uso:
    python3 perguntas.py            # últimos 30 dias
    python3 perguntas.py --dias 90
    python3 perguntas.py --seco
"""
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

GRUPO = Path("/workspace/group")
SLA = GRUPO / "atendimento_sla.jsonl"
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


# Ordem importa: casa a PRIMEIRA que bater. As mais específicas primeiro.
INTENCOES = [
    ("convênio", r"conv[êe]nio|unimed|hapvida|amil|bradesco|sulam|ipmt|assefaz|"
                 r"cassi|geap|plano de sa[úu]de|particular"),
    ("preço", r"valor|pre[çc]o|quanto custa|quanto [ée]|quanto fica|honor[áa]rio"),
    ("endereço / como chegar", r"endere[çc]o|onde fica|onde [ée]|localiza|"
                               r"como chego|estacionamento|refer[êe]ncia"),
    ("horário de funcionamento", r"que horas (abre|fecha)|hor[áa]rio de "
                                 r"(atendimento|funcionamento)|at[ée] que horas|"
                                 r"abre s[áa]bado|funciona s[áa]bado"),
    ("marcar consulta", r"marcar|agendar|consulta[r]?\b|hor[áa]rio dispon"),
    ("remarcar / cancelar", r"remarcar|desmarcar|cancelar|adiar|transferir"),
    ("cirurgia", r"cirurgia|catarata|refrativa|lasik|prk|pteri|lente intraocular"),
    ("exame", r"exame|topografia|mapeamento|biometria|campo visual|oct|"
              r"paquimetria|retina"),
    ("resultado / laudo", r"resultado|laudo|ficou pronto|j[áa] saiu"),
    ("receita / óculos", r"receita|[óo]culos|grau|lente de contato"),
    ("documento", r"atestado|declara[çc][ãa]o|relat[óo]rio m[ée]dico|nota fiscal"),
    ("pós-operatório", r"operei|operad[oa]|p[óo]s[- ]operat|colírio|coliro"),
]


# ⛔ ISTO NÃO É PERGUNTA, e separar importa. A primeira versão jogava
# saudação, frase pré-preenchida de anúncio e resposta de menu ("3") no balde
# de não classificadas: 342 de 351, o que faz o classificador parecer quebrado
# quando ele está certo — essas mensagens simplesmente não perguntam nada.
#
# O balde de não classificadas só tem valor se contiver PERGUNTAS que o
# classificador não soube ler. Misturar "Bom dia" ali destrói exatamente o
# sinal que ele existe para dar.
NAO_E_PERGUNTA = re.compile(
    r"^("
    r"(oi+|ol[áa]+|opa|bo[am]\s*(dia|tarde|noite)|boa|tudo\s*bem|como\s*vai)"
    r"([\s,!.?]+(oi+|ol[áa]+|bo[am]\s*(dia|tarde|noite)|tudo\s*bem))*"
    r"|sim|n[ãa]o|ok|obrigad[oa].*|\d{1,2}"          # menu e confirmação
    r"|ol[áa]! posso (ter|saber) mais informa[çc][õo]es sobre is[st]o\?"
    r"|ol[áa]! quero marcar minha consulta!"
    r")[\s!.,?❤️🙏😊👍]*$", re.I)


def rand_id(n=6):
    return "".join(random.choices(string.ascii_lowercase + string.digits, k=n))


def manda_ao_grupo(texto):
    IPC_MESSAGES_DIR.mkdir(parents=True, exist_ok=True)
    fp = IPC_MESSAGES_DIR / ("%d-%s.json" % (int(time.time() * 1000), rand_id()))
    tmp = Path(str(fp) + ".tmp")
    tmp.write_text(json.dumps({
        "type": "message", "origin": "perguntas",
        "chatJid": RELATORIO_JID,   # obrigatório; ver o ⛔ acima
        "groupFolder": RELATORIO_FOLDER,
        "text": texto,
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.rename(fp)


def calcula(dias=30):
    """(pessoas, temas ordenados, não classificadas) — sem imprimir nem mandar.

    ⚠️ Existe para o `resumo_semanal.py` reusar a mesma taxonomia. Duas listas
    de intenção divergiriam, e aí o resumo e o relatório diriam números
    diferentes para a mesma pergunta.
    """
    corte = (date.today() - timedelta(days=dias)).isoformat()
    if not SLA.exists():
        return set(), [], {}
    por_intencao = {nome: set() for nome, _ in INTENCOES}
    nao_class, pessoas = {}, set()
    for linha in SLA.open(encoding="utf-8"):
        try:
            m = json.loads(linha)
        except Exception:
            continue
        if m.get("direction") != "in" or (m.get("timestamp") or "")[:10] < corte:
            continue
        jid = m.get("jid")
        t = (m.get("text") or "").strip()
        if not t or t.startswith("["):
            continue
        pessoas.add(jid)
        if NAO_E_PERGUNTA.match(t):
            continue
        for nome, rx in INTENCOES:
            if re.search(rx, t, re.I):
                por_intencao[nome].add(jid)
                break
        else:
            nao_class.setdefault(jid, t[:70].replace("\n", " "))
    temas = sorted(((n, s) for n, s in por_intencao.items() if s),
                   key=lambda x: -len(x[1]))
    return pessoas, temas, nao_class


def main():
    dias = 30
    if "--dias" in sys.argv:
        dias = int(sys.argv[sys.argv.index("--dias") + 1])
    seco = "--seco" in sys.argv
    pessoas, temas, nao_class = calcula(dias)
    if not pessoas:
        print("sem dados.")
        print(json.dumps({"wakeAgent": False}))
        return

    # ⚠️ Quem tocou em ALGUM tema. A primeira versão subtraía quem alguma vez
    # mandou saudação — que é quase todo mundo — e anunciava "18 fizeram
    # alguma pergunta" em 351 pessoas.
    com_tema = set().union(*(s for _, s in temas)) if temas else set()
    L = ["💬 *Sobre o que falaram* — últimos %d dias" % dias]
    L.append("")
    L.append("%d pessoas escreveram · %d tocaram em algum tema abaixo"
             % (len(pessoas), len(com_tema)))
    L.append("_uma pessoa entra em todo tema que mencionou_")
    L.append("")
    for nome, jids in temas:
        L.append("• %3d  %s" % (len(jids), nome))

    # ⚠️ Não é rodapé: é a lista do que o classificador ainda não sabe ler.
    if nao_class:
        L.append("")
        L.append("*Fora dos temas: %d pessoas*" % len(nao_class))
        for t, n in Counter(nao_class.values()).most_common(5):
            L.append("  %dx  _%s_" % (n, t))

    texto = "\n".join(L)
    print(texto)
    if not seco:
        manda_ao_grupo(texto)
    print(json.dumps({"wakeAgent": False}))


if __name__ == "__main__":
  try:
    main()
  except Exception as e:
    import traceback
    tb = traceback.format_exc()
    try:
        manda_ao_grupo("❌ perguntas.py quebrou:\n```\n%s\n```" % tb[-1200:])
    except Exception:
        pass
    print(json.dumps({"wakeAgent": False, "data": {"error": str(e)}}))
