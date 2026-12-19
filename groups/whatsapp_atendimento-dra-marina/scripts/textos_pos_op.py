"""O texto PÓS-operatório que vai ao paciente. 100% FIXO.

⛔ CONTEÚDO DA DRA. MARINA, não meu. Veio do PDF "pós catarata" que ela já
entrega hoje (entregue pelo Thiago em 11/12/2026). As frases estão literais e
na ordem do documento; o que fiz foi formatar para WhatsApp. NENHUM MODELO
GERA TEXTO AQUI.

✅ OS TRÊS TÊM TEXTO, e cada um com o SEU prazo — ver `ATRASO_POR_CIRURGIA`.
O PRK não era adaptável a partir dos outros: ele dói nos primeiros dias, cicatriza epitélio e costuma usar
lente de contato terapêutica. Mandar o texto parecido seria pior que não
mandar nada, então `texto()` devolve None e o coletor reclama.

Medido em 11/12/2026: das 12 cirurgias finalizadas no último ano, 6 foram
catarata, 4 PRK e 2 LASIK. Com catarata e LASIK cobertos, falta 1 em cada 3.

⚠️ UMA FRASE É MINHA: a linha de contato, que deriva da assinatura
"WhatsApp : ( 86 ) ..." do rodapé do PDF. O telefone vem de `TELEFONE_MEDICA`
no ambiente — nunca do repositório, que é público.

⚠️ O TEXTO NÃO DIZ "HOJE" DE PROPÓSITO. A mensagem é disparada na noite da
cirurgia, mas `FINALIZADO` pode ser marcado com atraso e o envio escorregar um
dia. O documento dela fala em "primeiras horas ou dias", que continua correto
em qualquer dessas noites — escrever "hoje você operou" criaria uma mentira
que depende do horário em que a secretária fecha o prontuário.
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
    t = (os.environ.get("TELEFONE_MEDICA") or "").strip()
    if not t:
        raise TelefoneAusente(
            "TELEFONE_MEDICA ausente — confira FORWARDED_ENV_VARS em "
            "src/container-runner.ts e a chave no .env")
    return t


# ⚠️ MINHA, não dela: deriva da assinatura do rodapé do PDF.
def _contato():
    # Sem `if t else ""`: `telefone_medica()` levanta se faltar. Engolir aqui
    # foi exatamente o que deixou a mensagem sair truncada.
    return ("\n\nQualquer dúvida, o WhatsApp da Dra. Marina Costa é %s."
            % telefone_medica())


# ⛔ TEXTO NOVO, entregue pelo Thiago em 19/12/2026, SUBSTITUINDO a
# transcrição do PDF "pós catarata" que estava aqui.
#
# Muda de gênero, não só de palavras: era o GUIA COMPLETO de recuperação
# (2.228 caracteres, restrições de 5, 7, 15 e 30 dias) e virou um recado de
# PRIMEIRA NOITE, igual ao do LASIK. Faz sentido para a hora em que sai —
# 19:30 do dia da cirurgia, para quem acabou de operar e vai ler no celular
# com um olho incomodado.
#
# ⚠️ O QUE SE PERDE, e vale saber: as restrições longas (piscina 30 dias,
# maquiagem 15, esforço 7) não estão mais em lugar nenhum do automático. Se
# a clínica não as entrega em mãos, ninguém mais as recebe.
#
# ⚠️ O telefone vem como slot. O texto entregue trazia o número escrito —
# no repositório, que é PÚBLICO, ele não pode existir, nem em comentário.
# (Escrevi o número aqui na primeira versão e o teste pegou.)
CATARATA = (
    "Oi, *{primeiro_nome}*!\n\n"
    "Esperamos que você esteja descansando bem depois da cirurgia.\n\n"
    "É comum que a visão ainda esteja um pouco embaçada nesses primeiros "
    "dias.\n\n"
    "💧 Lembre-se de usar o colírio nos horários da receita.\n\n"
    "🛏️ Nesta noite, evite dormir sobre o lado do olho operado.\n\n"
    "⚠️ Caso sinta *dor forte* ou perceba uma *piora importante da visão*, "
    "mande uma mensagem imediatamente para a Dra. Marina: "
    "*{telefone_medica}*.\n\n"
    "📅 Ela te espera para o retorno no dia e no horário combinados.\n\n"
    "Desejamos uma noite tranquila! Vamos continuar acompanhando de perto "
    "sua recuperação.\n\n"
    "Sempre que precisar, conte conosco!\n\n"
    "Com carinho,"
)

# Texto entregue pelo Thiago em 11/12/2026 como o pós-operatório do LASIK.
#
# ⚠️ DE FORMA DIFERENTE DO DA CATARATA, e de propósito: este é um recado de
# PRIMEIRA NOITE — curto, para ler no celular logo depois de chegar em casa,
# com um olho ainda incomodado. O da catarata é o guia completo, com as
# restrições de 5, 7, 15 e 30 dias. São gêneros diferentes, não versões do
# mesmo texto.
#
# ⚠️ O conteúdo é dele; meu foi só a forma: emojis (pedidos), negrito nas
# palavras que a pessoa precisa achar correndo no escuro — "5 minutos", "dor
# forte", "visão piorou", o telefone — e o telefone virando slot do ambiente.
# Tirei um ponto final duplicado em "Descanse bem..".
#
# ⚠️ O NOME DA MÉDICA APARECE DUAS VEZES, não quatro. O original dizia
# "Dra. Marina" em quatro lugares; a pedido do Thiago virou pronome nos dois
# últimos. A primeira menção fica porque é ela que dá autoridade à instrução,
# e a da assinatura fica porque é a mesma das outras mensagens deste número.
LASIK = (
    "Oi, *{primeiro_nome}*.\n\n"
    "Esperamos que você esteja conseguindo descansar um pouco depois da "
    "cirurgia.\n\n"
    "A Dra. Marina pediu que a gente te lembrasse de alguns cuidados.\n\n"
    "👁️ É comum sentir ardência, lacrimejar e enxergar um pouco embaçado nas "
    "primeiras horas.\n\n"
    "💧 Use os colírios nos horários da receita. Se dois estiverem previstos "
    "para o mesmo horário, espere *5 minutos* entre eles.\n\n"
    "🚫 Evite esfregar os olhos e durma com o protetor, como foi orientado.\n\n"
    "⚠️ Se sentir *dor forte* ou perceber que a *visão piorou*, mande uma "
    "mensagem direto para ela: *{telefone_medica}*.\n\n"
    "📅 Ela te espera para o retorno no dia e no horário combinados.\n\n"
    "Com carinho,"
)

# ⛔ PRK, entregue pelo Thiago em 19/12/2026, e com um prazo PRÓPRIO: D+3,
# não a noite da cirurgia.
#
# Faz sentido clínico e é por isso que o prazo virou por cirurgia: no PRK a
# visão piora entre o terceiro e o quinto dia, quando a córnea ainda
# cicatriza. Uma mensagem na primeira noite chegaria antes do momento que
# assusta; no terceiro dia ela chega junto.
#
# ⚠️ Ele é o único que fala da LENTE TERAPÊUTICA — "não tente retirar". Nos
# outros dois essa instrução não existe porque a lente não existe.
PRK = (
    "Oi, *{primeiro_nome}*!\n\n"
    "Já se passaram alguns dias desde a sua cirurgia, e a Dra. Marina pediu "
    "que a gente te lembrasse de alguns cuidados.\n\n"
    "Nessa fase, o desconforto costuma diminuir, mas a visão ainda pode "
    "estar embaçada ou oscilar ao longo do dia. A recuperação visual do PRK "
    "acontece de forma gradual.\n\n"
    "💧 Continue usando os colírios nos horários da receita.\n\n"
    "🕶️ Use óculos de sol ao sair de casa durante o dia.\n\n"
    "🚫 Evite esfregar os olhos e *não tente retirar a lente de contato "
    "terapêutica*.\n\n"
    "Esperamos que esses próximos dias sejam mais confortáveis. Vamos "
    "continuar acompanhando sua recuperação.\n\n"
    "Conte com a gente durante essa etapa!\n\n"
    "Qualquer dúvida, o WhatsApp da Dra. Marina Costa é "
    "*{telefone_medica}*.\n\n"
    "Com carinho,"
)

# ⛔ QUANTOS DIAS DEPOIS DA CIRURGIA cada texto sai. Não é configuração solta:
# é clínica. Catarata e LASIK falam da PRIMEIRA NOITE e saem no dia; o PRK
# fala de "já se passaram alguns dias" e sai em D+3, quando a visão piora e
# o paciente se assusta.
#
# ⚠️ O prazo e o texto andam juntos. Mudar um sem o outro faz a mensagem
# mentir — "nesta noite" chegando no terceiro dia, ou "já se passaram alguns
# dias" chegando na primeira noite.
ATRASO_POR_CIRURGIA = {
    "CIRURGIA CATARATA": 0,
    "CIRURGIA LASIK": 0,
    "CIRURGIA PRK": 3,
}


# ⛔ Textos que já dizem como falar com a clínica. Não recebem a linha de
# contato — no PRK ela caía ENTRE o "Com carinho," e a assinatura, o que
# lê torto e ainda repete o que o texto acabou de dizer.
# ⛔ Vazio desde 19/12/2026: os três textos trazem o telefone no corpo. O PRK
# estava aqui porque não tinha número — e o Thiago mandou incluir, com razão:
# é justamente o paciente que no D+3 está enxergando pior e mais propenso a
# se assustar que ficaria sem como chamar.
SEM_CONTATO = set()


def atraso(cirurgia):
    """Dias após a cirurgia em que o texto dela deve sair, ou None."""
    return ATRASO_POR_CIRURGIA.get((cirurgia or "").strip().upper())


# ✅ OS TRÊS TÊM TEXTO desde 19/12/2026. A recusa por falta de texto segue de
# pé para qualquer cirurgia nova que apareça na agenda.
POR_CIRURGIA = {
    "CIRURGIA CATARATA": CATARATA,
    "CIRURGIA LASIK": LASIK,
    "CIRURGIA PRK": PRK,
}


def texto(cirurgia, nome_completo):
    """O texto pronto, ou None se não há pós-operatório para esta cirurgia.

    `None` é resposta legítima e o chamador TEM de tratar: hoje é o caso de
    PRK e LASIK, que são metade dos operados.
    """
    t = POR_CIRURGIA.get((cirurgia or "").strip().upper())
    if not t:
        return None
    # ⚠️ O telefone é slot em uns textos e vem do rodapé em outros. Passar
    # sempre, e só anexar `_contato()` a quem NÃO o traz no corpo, evita o
    # paciente ler o mesmo número duas vezes.
    chave = (cirurgia or "").strip().upper()
    corpo = t.format(primeiro_nome=primeiro_nome(nome_completo),
                     telefone_medica=telefone_medica())
    tem_no_corpo = "{telefone_medica}" in t or chave in SEM_CONTATO
    rodape = "" if tem_no_corpo else _contato()
    return corpo + rodape + "\n\n" + assinatura()
