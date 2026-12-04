#!/usr/bin/env python3
"""Manda UMA felicitação de aniversário. Texto 100% fixo.

Uso: python3 send_aniversario.py "Nome Paciente" "5586999999999"

⛔ NENHUM CONTEÚDO É GERADO POR LLM. O texto é a constante abaixo, com um único
campo preenchido: o primeiro nome. É o que torna este script elegível a falar
com paciente — o core só aceita `origin` da allowlist, e a allowlist existe
para que a única coisa que chega ao paciente seja template conferido por gente.

⛔ SEM CHAMADA PARA AÇÃO, E ISSO É DE PROPÓSITO. Nada de "agende sua consulta",
nada de desconto, nada de oferta. Publicidade médica tem regra do CFM, e uma
felicitação que emenda venda deixa de ser cortesia e vira anúncio não
solicitado para uma lista montada a partir de dado de saúde. A mensagem
cumprimenta e acaba.

Imprime {"wakeAgent": false} — envio mecânico, o agente não deve ser acordado.
"""
import json
import random
import string
import sys
import time
from pathlib import Path

from nome_paciente import primeiro_nome
from clinica import assinatura

IPC_MESSAGES_DIR = Path("/workspace/ipc/messages")

# ⚠️ A ASSINATURA AQUI É DIFERENTE DOS OUTROS TEMPLATES, e foi pedida assim
# pelo Thiago em 04/12/2026. Os outros quatro textos que saem deste mesmo
# número (lembrete, auto-resposta, nota) assinam "Clínica Dra. Marina Costa".
# Este assina "Lumis Oftalmologia". Se for rebrand, os outros quatro precisam
# mudar junto — paciente recebendo dois nomes do mesmo número é confusão que
# parece golpe.
TEMPLATE = (
    "Olá, *{primeiro_nome}*! 🎉\n\n"
    "Em nome da equipe da *Dra. Marina Costa*, desejamos um "
    "feliz aniversário.\n\n"
    "Que o início desse novo ciclo seja recheado com muita saúde, "
    "paz e felicidades para você!\n\n"
) + assinatura()


def rand_id(n=6):
    return "".join(random.choices(string.ascii_lowercase + string.digits, k=n))


def main():
    if len(sys.argv) < 3:
        print("Uso: send_aniversario.py 'Nome' 'telefone'", file=sys.stderr)
        print(json.dumps({"wakeAgent": False}))
        sys.exit(1)

    nome, telefone = sys.argv[1], sys.argv[2]
    # ⚠️ O 9º dígito NÃO é adivinhado aqui. O resolver de JID do core trata
    # isso, e tentar corrigir o número neste script já produziu "sent" para
    # ninguém no passado.
    jid = "%s@s.whatsapp.net" % telefone

    msg = TEMPLATE.format(primeiro_nome=primeiro_nome(nome))

    IPC_MESSAGES_DIR.mkdir(parents=True, exist_ok=True)
    fp = IPC_MESSAGES_DIR / ("%d-%s.json" % (int(time.time() * 1000), rand_id()))
    tmp = Path(str(fp) + ".tmp")
    tmp.write_text(json.dumps({
        "type": "message",
        "origin": "send_aniversario",  # exigido pelo core: só script fala com paciente
        "chatJid": jid,
        "text": msg,
        "groupFolder": "whatsapp_atendimento-dra-marina",
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
    }, ensure_ascii=False, indent=2))
    tmp.rename(fp)

    print(json.dumps({"wakeAgent": False}))


if __name__ == "__main__":
    main()
