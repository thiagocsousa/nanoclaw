#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Confere o GABARITO contra si mesmo, sem chamar modelo nenhum.

## Por que isto existe

O H03 só apareceu porque o modelo discordou do rótulo. Onde o modelo concorda
com um rótulo errado, o erro fica invisível e entra na acurácia como acerto.
Então o gabarito precisa ser conferido por uma via que não passe pelo modelo.

A via é a redundância que a suíte já tem: cada turno declara o rótulo
(`intencao_esperada`) **e** o que o texto deve ou não conter (`esperado`,
`proibido`). Os dois foram escritos em momentos diferentes, para propósitos
diferentes. Quando discordam, um dos dois está errado, e é cheiro de defeito
mesmo sem saber qual.

Roda local, em segundos, e não gasta token.
"""
import json
import os
import re
import sys
from pathlib import Path

GRUPO = Path(os.environ.get("GRUPO_DIR", "groups/whatsapp_atendimento-teste"))
SUITE = Path(os.environ.get("SUITE", "tests/conversas-lara.json"))
# `esperado` guarda REGEX, não texto. Procurar /recep[çc][ãa]o/ dentro da string
# "recep[çc][ãa]o" não casa: os colchetes ali são literais do padrão. Então a
# detecção é no nível do padrão, por uma subcadeia que sobrevive a qualquer
# grafia dele.
#
# ⛔ ERA "instante", e isso VENCEU. "Só um instante." foi removido de todos os
# textos em 10/12/2026 — é a frase que vazou para 5 pacientes, e
# `lara-so-de-noite.test.ts` hoje PROÍBE que ela volte. Com a assinatura antiga
# esta checagem ficou insatisfazível: para passar nela, um cenário de escalada
# teria de esperar uma frase que outro teste proíbe. Resultado: 13 cenários
# acusados de "ESCALA SEM A FRASE" por estarem certos.
#
# A assinatura agora é "recep", que é a parte estável dos DOIS textos de escalada:
# o padrão diz "a recepção resolve isso {quando_responde}" e o do `clinico` diz
# "a recepção responde {quando_responde}".
def pede_frase_de_escala(padroes):
    return any("recep" in r.lower() for r in padroes)
EXEMPLO = {
    "valor_consulta": "430,00", "valor_desconto": "300,00", "dia": "segunda",
    "data": "06/10", "hora": "09:20", "dia_pedido": "sábado",
}


def texto_de(tabela, intencao):
    """Os textos do rótulo como o paciente os receberia, fecho incluído.

    O fecho é acrescentado pelo host quando `fecho` é true, então sem ele a
    checagem acusava o endereço de não atender o próprio cenário.
    """
    d = tabela["intencoes"].get(intencao) or {}
    sufixo = "\n\nAjudo em algo mais?" if d.get("fecho") else ""
    saida = []
    for t in d.get("textos") or []:
        for k, v in EXEMPLO.items():
            t = t.replace("{%s}" % k, v)
        saida.append(re.sub(r"\{\w+\}", "...", t) + sufixo)
    return saida


def main():
    tabela = json.loads((GRUPO / "templates.json").read_text(encoding="utf-8"))
    suite = json.loads(SUITE.read_text(encoding="utf-8"))
    escalam = {n for n, d in tabela["intencoes"].items() if d.get("acao") == "escalar"}

    def acao(nome):
        if nome in escalam or nome == "DESCONHECIDO":
            return "escalar"
        return (tabela["intencoes"].get(nome) or {}).get("acao", "?")

    # Os textos das perguntas que SÓ O HOST faz. Ver o comentário no laço.
    do_host = [
        x
        for n, d in tabela["intencoes"].items()
        if d.get("so_do_host") is True
        for x in texto_de(tabela, n)
    ]

    achados = []
    for c in suite["cenarios"]:
        for t in c["turnos"]:
            rot = t.get("intencao_esperada")
            if not rot:
                continue
            # Checagens nomeadas (@regra) são código, não regex de texto.
            # `exige` entra junto: é a mesma asserção, só que dura.
            esp = [r for r in (t.get("esperado") or []) + (t.get("exige") or [])
                   if not r.startswith("@")]
            pro = [r for r in t.get("proibido") or [] if not r.startswith("@")]
            a = acao(rot)
            pede_escala = pede_frase_de_escala(esp)
            textos = texto_de(tabela, rot)

            # ⛔ ESCALAR NÃO QUER DIZER FICAR CALADO, e esta regra supunha que
            # sim até 22/12/2026. `menor_de_idade` tem `acao: escalar` E texto
            # próprio aprovado ("...a partir dos 18 anos"): o paciente recebe a
            # resposta e o caso vai para um humano. Os dois, não um ou outro.
            #
            # Com a suposição antiga, J01, J02 e J03 eram acusados por esperarem
            # exatamente a frase que o rótulo manda — 3 das 7 divergências que
            # este arquivo reportava eram dele mesmo. E o custo é o de sempre:
            # acusação falsa gasta a atenção que a verdadeira vai precisar.
            #
            # Agora só acusa quando o texto do PRÓPRIO rótulo não dá conta do
            # que o cenário pede. Aí sim os dois discordam de verdade.
            satisfeito = bool(textos) and all(
                any(re.search(rx, txt, re.I) for txt in textos) for rx in esp
            )
            if a == "escalar" and esp and not pede_escala and not satisfeito:
                achados.append((c["id"], rot, "ESCALA SEM A FRASE",
                                "rótulo escala, mas o `esperado` pede %r" % esp[:2]))
            if a != "escalar" and pede_escala:
                achados.append((c["id"], rot, "FRASE SEM ESCALA",
                                "`esperado` pede 'Só um instante' e o rótulo age '%s'" % a))
            # O texto aprovado do rótulo viola uma proibição do próprio cenário?
            #
            # ⛔ SALTA QUANDO O TURNO DECLARA INTERCEPTAÇÃO, pela mesma razão do
            # bloco de baixo e na mesma data (21/12/2026). Se o `esperado`/`exige`
            # do turno casa com a fala de uma intenção `so_do_host`, o cenário
            # está dizendo que quem responde ali é o HOST, não o rótulo — e aí o
            # texto do rótulo não é o que sai, então compará-lo com a proibição
            # mede a coisa errada.
            #
            # O caso concreto: CT01/CT02 proíbem a HORA no turno em que a Lara
            # pergunta da cirurgia anterior. O rótulo é `horario_oferta`, cujo
            # texto traz hora de propósito. A proibição é certa — ofertar antes de
            # perguntar obrigaria a desdizer — e era o conferidor que não
            # modelava o gate.
            esperados = esp + [r for r in t.get("exige") or []
                               if not r.startswith("@")]
            intercepta = any(
                re.search(rx, x, re.I) for rx in esperados for x in do_host
            )
            for rx in [] if intercepta else pro:
                for txt in textos:
                    if re.search(rx, txt, re.I):
                        achados.append((c["id"], rot, "TEXTO PROIBIDO",
                                        "o texto do rótulo casa /%s/" % rx))
            # O texto aprovado atende o que o cenário exige?
            #
            # ⛔ O HOST INTERCEPTA, e por isso o texto do rótulo não é sempre o
            # que sai. Antes de ofertar horário ele pergunta da lente de contato
            # (refrativa) ou da cirurgia anterior (rotina com 55+); antes disso
            # pode perguntar cidade ou convênio. Essas perguntas são intenções
            # `so_do_host`: o modelo não pode escolhê-las, só o host as emite.
            #
            # Sem isto o conferidor acusava o A01 — o cenário do fluxo feliz,
            # canônico — de "nenhum texto do rótulo casa /lente de contato/",
            # quando o cenário está certo e descreve exatamente o que acontece.
            #
            # ⚠️ Isto NÃO afrouxa a checagem: o `esperado` continua tendo de casar
            # com algum texto APROVADO da tabela. O que muda é de qual intenção
            # ele pode vir — a do rótulo ou a de uma pergunta que só o host faz.
            if a == "responder" and textos:
                for rx in esp:
                    if any(re.search(rx, x, re.I) for x in textos):
                        continue
                    if any(re.search(rx, x, re.I) for x in do_host):
                        continue
                    achados.append((c["id"], rot, "TEXTO NAO ATENDE",
                                    "nenhum texto do rótulo casa /%s/" % rx))

    if not achados:
        print("gabarito consistente: nenhuma divergência entre rótulo e esperado/proibido")
        return 0
    print("%d divergência(s) entre o rótulo e o esperado/proibido do mesmo turno:\n" % len(achados))
    for cid, rot, tipo, detalhe in achados:
        print("  %-5s %-22s %-18s %s" % (cid, rot, tipo, detalhe))
    print("\nCada uma é um dos dois errado. Resolver ANTES de pontuar o classificador:")
    print("rótulo errado entra na acurácia como acerto quando o modelo concorda com ele.")
    return 1


if __name__ == "__main__":
    sys.exit(main())
