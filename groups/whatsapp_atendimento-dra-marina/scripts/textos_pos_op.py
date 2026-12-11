"""O texto PÓS-operatório que vai ao paciente. 100% FIXO.

⛔ CONTEÚDO DA DRA. MARINA, não meu. Veio do PDF "pós catarata" que ela já
entrega hoje (entregue pelo Thiago em 11/12/2026). As frases estão literais e
na ordem do documento; o que fiz foi formatar para WhatsApp. NENHUM MODELO
GERA TEXTO AQUI.

⛔ FALTA O PRK, e esta é a limitação que resta. Catarata e LASIK têm texto;
PRK não, e NÃO é adaptável a partir dos outros: ele dói nos primeiros dias, cicatriza epitélio e costuma usar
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


# Ordem, títulos e frases idênticos ao PDF "pós catarata".
CATARATA = (
    "Olá, *{primeiro_nome}*!\n\n"
    "Seguem suas *orientações pós-operatórias — cirurgia de catarata*.\n\n"
    "Para garantir uma recuperação bem-sucedida e o melhor resultado possível "
    "após sua cirurgia de catarata, é importante seguir estas orientações "
    "cuidadosamente:\n\n"
    "🗓 *1. Primeiros dias após a cirurgia*\n"
    "• *Visão*: É normal a visão ficar embaçada nas primeiras horas ou dias. "
    "A melhora costuma ser gradual.\n"
    "• *Sensação ocular*: Você pode sentir um leve desconforto, "
    "lacrimejamento, ardência ou sensação de areia. Esses sintomas geralmente "
    "melhoram com o uso dos colírios.\n\n"
    "💧 *2. Uso dos colírios*\n"
    "• Use os colírios exatamente como orientado.\n"
    "• Lave bem as mãos antes da aplicação.\n"
    "• Aguarde *5 minutos entre um colírio e outro*.\n\n"
    "🚫 *3. O que evitar nos primeiros dias*\n"
    "• Coçar ou apertar os olhos.\n"
    "• Dormir do lado operado (nos primeiros 5 dias).\n"
    "• Esforço físico, carregar peso ou se abaixar bruscamente (por cerca de "
    "7 dias).\n"
    "• Exposição a ambientes com poeira, vento forte ou fumaça.\n"
    "• Maquiagens e cremes na região dos olhos (evitar por 15 dias).\n"
    "• Piscinas e praia por pelo menos *30 dias*.\n"
    "• Dirigir até liberação médica.\n\n"
    "😎 *4. Cuidados com a higiene*\n"
    "• Pode lavar o rosto e tomar banho normalmente, evitando que entre água "
    "ou sabão diretamente nos olhos.\n"
    "• Evite lavar o cabelo nos primeiros 2 dias — se necessário, peça ajuda "
    "ou lave inclinando a cabeça para trás.\n\n"
    "📞 *5. Fique atento aos sinais de alerta*\n"
    "Entre em contato com a equipe médica caso apresente:\n"
    "• Dor intensa ou piorando progressivamente.\n"
    "• Vermelhidão persistente.\n"
    "• Queda súbita da visão.\n"
    "• Secreção amarelada ou purulenta.\n\n"
    "📅 *6. Retorno ao consultório*\n"
    "• As consultas de acompanhamento são fundamentais para avaliar sua "
    "recuperação e ajustar o uso dos colírios. Não deixe de comparecer.\n\n"
    "✅ *Dicas finais*\n"
    "• Use óculos escuros nos primeiros dias para conforto e proteção.\n"
    "• A visão costuma estabilizar ao longo das primeiras semanas.\n"
    "• A depender da lente implantada, pode ser necessário o uso de óculos "
    "para perto ou longe após a cirurgia — isso será avaliado nas consultas.\n\n"
    "*Conte conosco nesse momento!* Nossa equipe está à disposição para "
    "qualquer dúvida."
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
    "A Dra. Marina pediu que a gente te lembrasse de alguns cuidados para "
    "esta primeira noite.\n\n"
    "👁 É comum sentir ardência, lacrimejar e enxergar um pouco embaçado nas "
    "primeiras horas.\n\n"
    "💧 Use os colírios nos horários da receita. Se dois estiverem previstos "
    "para o mesmo horário, espere *5 minutos* entre eles.\n\n"
    "🚫 Evite esfregar os olhos e durma com o protetor, como foi orientado.\n\n"
    "⚠️ Se sentir *dor forte* ou perceber que a *visão piorou*, mande uma "
    "mensagem direto para ela: *{telefone_medica}*.\n\n"
    "📅 Ela te espera para o retorno no dia e no horário combinados.\n\n"
    "Descanse bem. ❤️"
)

# ⛔ "CIRURGIA PRK" CONTINUA DE FORA. É o último buraco: 4 das 12 cirurgias do
# último ano. PRK dói nos primeiros dias e cicatriza epitélio — nem o texto da
# catarata nem o do LASIK servem.
POR_CIRURGIA = {
    "CIRURGIA CATARATA": CATARATA,
    "CIRURGIA LASIK": LASIK,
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
    corpo = t.format(primeiro_nome=primeiro_nome(nome_completo),
                     telefone_medica=telefone_medica())
    rodape = "" if "{telefone_medica}" in t else _contato()
    return corpo + rodape + "\n\n" + assinatura()
