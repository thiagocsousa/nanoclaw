"""O texto pré-operatório que vai ao paciente. UMA mensagem, 100% FIXA.

⛔ ESTE CONTEÚDO É DA DRA. MARINA, não meu. Veio dos PDFs que ela usa hoje
("ORIENTAÇÕES - FACO" e "ORIENTAÇÕES - PRK", entregues pelo Thiago em
11/12/2026). As frases estão literais e NA ORDEM DO DOCUMENTO. O que fiz foi
formatar para WhatsApp (marcadores, negrito) e remover o que ele pediu.
NENHUM MODELO GERA TEXTO AQUI — é o que torna este pipeline elegível a falar
com paciente, porque o core só aceita `origin` da allowlist, e a allowlist
existe para que só chegue ao paciente texto conferido por gente.

⛔ O QUE SAIU, a pedido do Thiago: pagamento e guias — só instrução clínica.
Duas linhas do FACO: "Realize o pagamento ou entrega das guias até 48h antes"
e, da lista de cancelamento, "Falta de pagamento ou guias autorizadas até 48h
antes". Mais nada foi retirado.

⚠️ UMA MENSAGEM SÓ, decidido por ele em 11/12/2026. A versão anterior deste
arquivo dividia em "preparo" e "véspera"; dividir obrigava a decidir qual
parágrafo ia em qual mensagem, o que é editar o conteúdo dela por sequência.
Mantendo a ordem do documento, essa decisão deixa de existir — e some junto a
única frase que eu tinha inventado ("na véspera enviaremos...").

⚠️ UMA FRASE AINDA É MINHA: a linha de contato, que deriva da assinatura
"WhatsApp: ( 86 ) ..." do PDF. O telefone vem de `TELEFONE_MEDICA` no
ambiente — NUNCA do repositório, que é público.

⛔ O QUE NÃO ESTÁ NO TEXTO E NÃO VAI ESTAR: horário. A agenda tem hora (slots
de 20-30 min), mas o próprio documento dela diz que a equipe do hospital
confirma o horário exato de chegada um dia antes. Mandar um horário que o
hospital depois contradiz é o tipo de erro que faz o paciente perder a
cirurgia. A mensagem leva a DATA, que a agenda sabe.

⛔ LASIK NÃO TEM TEXTO. O documento refrativo dela é "Técnica PRK", e PRK e
LASIK são procedimentos diferentes. Há LASIK na agenda; `texto()` devolve
None e o coletor RECLAMA, em vez de mandar orientação de PRK para quem vai
fazer outra coisa.
"""
import os

from clinica import assinatura
from nome_paciente import primeiro_nome


class TelefoneAusente(RuntimeError):
    """O telefone da médica não chegou ao container.

    ⛔ ISSO JÁ FOI PARA PACIENTE. Em 11/12/2026, duas pacientes recém-operadas
    de LASIK receberam "se sentir dor forte ou a visão piorar, mande uma
    mensagem direto para ela: **." — o slot renderizou vazio porque
    `TELEFONE_MEDICA` não estava em `FORWARDED_ENV_VARS`.

    Uma mensagem que manda o paciente procurar a médica SEM dizer como é pior
    que não mandar mensagem nenhuma. Por isso a ausência levanta erro em vez
    de virar string vazia: melhor o pipeline falhar ruidosamente e alguém
    perceber do que entregar uma instrução de emergência truncada.
    """


def telefone_medica():
    """⚠️ Do ambiente, nunca do repositório. Ver `src/templates.ts`, que faz o
    mesmo para o agente — o número já vazou para o repo público uma vez."""
    t = (os.environ.get("TELEFONE_MEDICA") or "").strip()
    if not t:
        raise TelefoneAusente(
            "TELEFONE_MEDICA ausente — confira FORWARDED_ENV_VARS em "
            "src/container-runner.ts e a chave no .env")
    return t


# ⚠️ MINHA, não dela: deriva da assinatura "WhatsApp: ( 86 ) ..." do PDF.
def _contato():
    # Sem `if t else ""`: `telefone_medica()` levanta se faltar. Engolir aqui
    # foi exatamente o que deixou a mensagem sair truncada.
    return ("\n\nQualquer dúvida, o WhatsApp da Dra. Marina Costa é %s."
            % telefone_medica())


# Ordem, títulos e frases idênticos ao PDF "ORIENTAÇÕES - FACO".
CATARATA = (
    "Olá, *{primeiro_nome}*!\n\n"
    "Seguem suas *orientações pré-operatórias para Cirurgia de Catarata*.\n\n"
    "*Cirurgia*: Facoemulsificação com Implante de Lente Intraocular\n"
    "*Data da cirurgia*: {data_cirurgia}\n\n"
    "É importante segui-las para garantir uma experiência segura e eficaz.\n\n"
    "✅ *Nos dias que antecedem a cirurgia*\n"
    "• Você pode manter suas atividades habituais normalmente.\n"
    "• Continue usando suas medicações de rotina, exceto se o oftalmologista "
    "ou cardiologista tiver orientado o contrário.\n"
    "• Faça sua higiene pessoal normalmente.\n"
    "• Aguarde o contato da equipe do hospital um dia antes, com a "
    "confirmação do horário exato da chegada.\n\n"
    "📍 *No dia da cirurgia*\n\n"
    "🕕 *Jejum*\n"
    "• Até 8 horas antes: refeição completa e normal.\n"
    "• Até 6 horas antes: leite puro sem açúcar ou suco diluído e coado + 2 "
    "torradas ou 2 bolachas de água e sal (máx. 100 mL).\n"
    "• Até 2 horas antes: apenas líquidos claros (água, chá sem açúcar, suco "
    "de maçã ou maracujá coado e diluído, ou isotônicos como Gatorade) — "
    "máx. 100 mL (adultos).\n"
    "• Medicações de uso contínuo: podem ser tomadas com até 100 mL de água, "
    "até 2h antes da cirurgia.\n\n"
    "🧼 *Higiene*\n"
    "• Tome banho normalmente e lave bem o rosto com sabonete comum.\n"
    "• Não use maquiagem, cremes ou hidratantes na face.\n\n"
    "👕 *Roupas e objetos*\n"
    "• Use roupas confortáveis e fáceis de vestir/trocar.\n"
    "• Não traga objetos de valor, como joias, relógios, brincos ou colares.\n\n"
    "📄 *Levar para o hospital*\n"
    "• Exames clínicos e parecer cardiológico atualizados.\n"
    "• Documentos pessoais.\n"
    "• Acompanhante maior de idade.\n\n"
    "⚠️ *Motivos que podem levar ao cancelamento da cirurgia*\n"
    "• Não apresentar os exames pré-operatórios ou parecer cardiológico.\n"
    "• Jejum incorreto ou descumprimento das orientações.\n"
    "• Estar com sintomas gripais, febre, mal-estar ou outras condições "
    "clínicas desfavoráveis.\n"
    "• Estar sem acompanhante ou com acompanhante menor de idade.\n\n"
    "*Observações finais*\n"
    "• O retorno pós cirúrgico costuma ser agendado para cerca de 30 dias "
    "após o procedimento, salvo orientações específicas.\n"
    "• As orientações sobre uso de medicações, curativos, cuidados ao dormir, "
    "cicatrização e retirada de pontos serão passadas no momento da alta "
    "hospitalar."
)

# Ordem, títulos e frases idênticos ao PDF "ORIENTAÇÕES - PRK".
PRK = (
    "Olá, *{primeiro_nome}*!\n\n"
    "Seguem suas *orientações pré-operatórias para Cirurgia Refrativa*.\n\n"
    "*Cirurgia Refrativa*: Técnica PRK\n"
    "*Data da cirurgia*: {data_cirurgia}\n\n"
    "É importante segui-las para garantir uma experiência segura e eficaz.\n\n"
    "• *Jejum*: Alimentação normal. Dê preferência a alimentos leves antes da "
    "cirurgia.\n"
    "• *Cuidados com a Higiene*: Lave o rosto e olhos antes de ir para o "
    "local da cirurgia, evitando maquiagens, cremes e perfumes.\n"
    "• *Acompanhante*: É obrigatório trazer um acompanhante no dia da "
    "cirurgia, pois você não estará apto(a) a dirigir ou se deslocar "
    "sozinho(a) após o procedimento. O mesmo deverá estar munido de seu "
    "documento de identificação com foto.\n"
    "• *Vestuário*: Use roupas confortáveis e fáceis de trocar. Evite "
    "acessórios (relógios, brincos...), pois será necessário retirá-los antes "
    "da cirurgia.\n"
    "• *Esclarecimentos*: Se tiver dúvidas ou preocupações, entre em contato "
    "conosco para orientações antes da cirurgia.\n"
    "• *Levar seus exames.*\n\n"
    "*Lembre-se*: Sua preparação e cuidado no pré-operatório são fundamentais "
    "para o sucesso da cirurgia. Estamos aqui para apoiá-lo(a) em cada passo "
    "deste processo."
)

# procedimento (como vem da CNN) -> template
# ⛔ "CIRURGIA LASIK" NÃO ESTÁ AQUI de propósito. Ver o aviso no topo.
POR_CIRURGIA = {
    "CIRURGIA CATARATA": CATARATA,
    "CIRURGIA PRK": PRK,
}


def texto(cirurgia, nome_completo, data_cirurgia):
    """O texto pronto, ou None se não há template para esta cirurgia.

    `None` é resposta legítima e o chamador TEM de tratar: é o caso da LASIK,
    e silenciar isso mandaria orientação de PRK para quem fará outra coisa.

    ⚠️ RECEBE O NOME INTEIRO e extrai o primeiro aqui, com `primeiro_nome`.
    A primeira versão exigia que o chamador já extraísse, e
    `src/nome-paciente.test.ts` cobrou — com razão: o módulo que escreve o
    "Olá, *fulano*" é o que tem de decidir como esse nome é cortado. Deixar
    isso no chamador é o caminho para o segundo chamador cortar diferente.
    """
    t = POR_CIRURGIA.get((cirurgia or "").strip().upper())
    if not t:
        return None
    return (t.format(primeiro_nome=primeiro_nome(nome_completo),
                     data_cirurgia=data_cirurgia)
            + _contato() + "\n\n" + assinatura())
