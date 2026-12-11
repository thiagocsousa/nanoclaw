"""O texto PÓS-operatório que vai ao paciente. 100% FIXO.

⛔ CONTEÚDO DA DRA. MARINA, não meu. Veio do PDF "pós catarata" que ela já
entrega hoje (entregue pelo Thiago em 11/12/2026). As frases estão literais e
na ordem do documento; o que fiz foi formatar para WhatsApp. NENHUM MODELO
GERA TEXTO AQUI.

⛔ SÓ CATARATA TEM TEXTO, e esta é a limitação que importa. Dos três
procedimentos que aparecem na agenda, só a catarata tem documento
pós-operatório. PRK e LASIK não têm, e NÃO são adaptáveis a partir do da
catarata: o PRK dói nos primeiros dias, cicatriza epitélio e costuma usar
lente de contato terapêutica; a catarata não. Mandar o texto parecido seria
pior que não mandar nada, então `texto()` devolve None e o coletor reclama.

Medido em 11/12/2026, para dimensionar o buraco: das 12 cirurgias finalizadas
no último ano, 6 foram catarata, 4 PRK e 2 LASIK. Metade dos pacientes
operados fica sem pós-operatório até esses dois textos existirem.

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


def telefone_medica():
    return (os.environ.get("TELEFONE_MEDICA") or "").strip()


# ⚠️ MINHA, não dela: deriva da assinatura do rodapé do PDF.
def _contato():
    t = telefone_medica()
    return ("\n\nQualquer dúvida, o WhatsApp da Dra. Marina Costa é %s." % t
            if t else "")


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

# ⛔ "CIRURGIA PRK" e "CIRURGIA LASIK" NÃO ESTÃO AQUI. Ver o aviso no topo.
POR_CIRURGIA = {
    "CIRURGIA CATARATA": CATARATA,
}


def texto(cirurgia, nome_completo):
    """O texto pronto, ou None se não há pós-operatório para esta cirurgia.

    `None` é resposta legítima e o chamador TEM de tratar: hoje é o caso de
    PRK e LASIK, que são metade dos operados.
    """
    t = POR_CIRURGIA.get((cirurgia or "").strip().upper())
    if not t:
        return None
    return (t.format(primeiro_nome=primeiro_nome(nome_completo))
            + _contato() + "\n\n" + assinatura())
