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


# ⛔ TEXTO NOVO, entregue pelo Thiago em 19/12/2026, SUBSTITUINDO a
# transcrição do PDF "ORIENTAÇÕES - FACO" que estava aqui.
#
# Três diferenças que mudam o desenho, não só as palavras:
#
# 1. ⛔ DIZ "AMANHÃ". É mensagem de VÉSPERA, então o gatilho da catarata
#    passou de D-2 para D-1. Disparar em D-2 faria o texto mentir na primeira
#    linha e o paciente se programar para o dia errado.
# 2. Junta pré e pós num texto só: metade é o dia da cirurgia, metade é a
#    recuperação. O PDF antigo separava.
# 3. ⚠️ TRAZ A PRÓPRIA LINHA DE CONTATO ("Qualquer dúvida, conte conosco!"),
#    sem telefone. Por isso entra em `SEM_CONTATO`: anexar o
#    "Qualquer dúvida, o WhatsApp da Dra. Marina Costa é ..." daria duas
#    frases de contato seguidas.
#
#    A ASSINATURA, essa é a padrão, a pedido dele (19/12/2026). O texto que
#    ele entregou terminava em "Com carinho, Lumis Oftalmologia"; trocado por
#    `clinica.assinatura()`, que é a mesma dos outros textos deste número.
#    Paciente que recebe duas marcas do mesmo WhatsApp desconfia, e a
#    assinatura mora em UM lugar justamente para não divergir.
CATARATA = (
    "Oi, *{primeiro_nome}*! Tudo bem?\n\n"
    "Amanhã é o dia da sua cirurgia de catarata! A Dra. Marina pediu que a "
    "gente te lembrasse de algumas orientações importantes.\n\n"
    "🕐 Chegue ao hospital no horário combinado e respeite as orientações de "
    "jejum que recebeu.\n\n"
    "💊 Siga as orientações sobre suas medicações habituais.\n\n"
    "👕 Use roupas confortáveis e evite maquiagem, cremes no rosto e "
    "acessórios.\n\n"
    "👥 Lembre-se de ir com um acompanhante.\n\n"
    "*Sobre a sua recuperação:*\n\n"
    "👁️ Nos primeiros dias, a visão ainda pode estar um pouco embaçada. "
    "Também pode ocorrer leve ardência, lacrimejamento e sensibilidade à "
    "luz.\n\n"
    "💧 Use o colírio nos horários indicados na receita. Lave as mãos antes "
    "da aplicação e evite encostar a ponta do frasco no olho.\n\n"
    "🛏️ Evite dormir sobre o lado do olho operado durante os primeiros 7 "
    "dias.\n\n"
    "🚿 Você poderá tomar banho e lavar os cabelos, tomando cuidado para não "
    "deixar cair água ou shampoo diretamente no olho.\n\n"
    "🚫 Evite esfregar os olhos, carregar peso e realizar esforços físicos "
    "intensos nos primeiros dias.\n\n"
    "🏠 Não será necessário ficar de repouso absoluto. Você poderá realizar "
    "atividades leves, ler, assistir à televisão e utilizar o celular, "
    "conforme se sentir confortável.\n\n"
    "Queremos que você chegue amanhã com tranquilidade. Estaremos com você "
    "durante essa etapa e ao longo da sua recuperação.\n\n"
    "Qualquer dúvida, conte conosco!"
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

# ⛔ Textos que já dizem como falar com a clínica. Recebem a assinatura
# padrão, mas NÃO a linha de contato — anexá-la daria duas frases seguidas
# dizendo a mesma coisa.
SEM_CONTATO = {"CIRURGIA CATARATA"}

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
    corpo = t.format(primeiro_nome=primeiro_nome(nome_completo),
                     data_cirurgia=data_cirurgia)
    chave = (cirurgia or "").strip().upper()
    rodape = "" if chave in SEM_CONTATO else _contato()
    return corpo + rodape + "\n\n" + assinatura()
