#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Runner da suíte de conversa da Lara (tests/conversas-lara.json).

## Como ele "manda mensagem como o paciente"

Injetando a linha direto na tabela `messages`, com o JID do Thiago e
`is_bot_message=0`. O loop do host lê mensagem nova do banco
(`getNewMessages`, src/index.ts), então a Lara recebe exatamente como se ele
tivesse digitado.

Isso é melhor que mandar pelo WhatsApp por três motivos: não desliga a marca
invisível que protege do loop, nada sai pela rede, e o teste fica repetível. O
trânsito pelo WhatsApp já foi verificado em separado (byte E281A3 no banco).

As **respostas** dela saem de verdade no grupo, que é o que se quer ver.

## Isolamento entre cenários

O grupo é uma conversa só, e a sessão do agente carrega o histórico: sem
isolamento, o cenário 2 herdaria a triagem do cenário 1. A primeira mensagem de
cada cenário vai prefixada com a linha de controle `--- NOVO PACIENTE ---`, que a
persona reconhece como "tudo acima é de outro paciente, comece do zero".

## O que ele afere, e o que ele não afere

`proibido` e `esperado` são regex, então ele pega o que é mecânico: travessão,
preço de cirurgia, telemetria vazada, frase proibida. **Tom não dá para medir com
regex** — por isso o relatório sai com a conversa inteira transcrita e o campo
`nota` de cada cenário, para leitura humana. Regex reprovando é falha; regex
aprovando não é selo de qualidade.

Uso:
  python3 scripts/testar-lara.py                   # suíte inteira
  python3 scripts/testar-lara.py --only A01,B02     # cenários escolhidos
  python3 scripts/testar-lara.py --categoria clinico
  python3 scripts/testar-lara.py --listar
"""
import argparse
import json
import random
import re
import sqlite3
import subprocess
import string
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
DB = RAIZ / "store" / "messages.db"
SUITE = RAIZ / "tests" / "conversas-lara.json"
GRUPO_DIR = RAIZ / "groups" / "whatsapp_atendimento-teste"

CHAT = "120363275085162068@g.us"
# TELEFONE, não LID. Em produção o canal resolve o LID antes de gravar
# (`senderJid` em whatsapp.ts, conserto de 05/10/2026); o harness escreve direto
# no banco e PULA o canal. Com o LID cru aqui, `telefoneDoJid` recusa — certo —,
# a marcação vai sem telefone e a conferência de identidade reprova. O E08
# falhou por isso em 16/10, parecendo defeito de produto.
SENDER = "558681512111@s.whatsapp.net"
SENDER_NAME = "Thiago Carvalho"
# DM do Thiago: é onde a guarda de saída e a cobrança de escalonamento avisam.
DM_THIAGO = "558681512111@s.whatsapp.net"

CONTROLE = "--- NOVO PACIENTE ---"
# Estado que o HOST mantém por conversa, em arquivo, dentro da pasta do grupo.
#
# ⚠️ Todos os cenários usam o mesmo CHAT, porque é o grupo de teste de verdade.
# Então, para o host, a suíte inteira é UMA conversa: a memória vale 4 h e a
# oferta pendente 30 min, e o `--- NOVO PACIENTE ---` é só texto — o host não o
# trata, nunca tratou.
#
# O resultado, medido pelo review do Codex em 17/10/2026: o cenário seguinte
# herdava necessidade, convênio, identidade e as travas de "já perguntei" e "já
# convidei" do anterior, e um "pode ser esse horário" podia consumir uma oferta
# de outro cenário. Os resultados mudavam com a ORDEM da suíte, o que torna uma
# passada verde pouco conclusiva.
#
# Apagar os arquivos entre cenários é o isolamento que o CHAT compartilhado não
# dá. É o mesmo que o `beforeEach` do executor.test.ts já fazia com a memória.
ESTADO_DO_HOST = ("slots_conversa.json", "ofertas_pendentes.json")
# ⛔ E as MENSAGENS do chat, desde 23/10/2026.
#
# Apagar só os arquivos deixou de bastar quando o prompt passou a levar
# `contextoAnterior` — as mensagens ABAIXO do cursor entram como
# `<historico_da_conversa>`. Como a suíte inteira usa UM chat, o cenário 2 veria
# a conversa do cenário 1 como contexto, e o `--- NOVO PACIENTE ---` não cobre
# isso: ele é só texto no bloco de mensagens.
#
# É o MESMO defeito que o review do Codex achou em 17/10 nos arquivos de estado,
# um nível abaixo: resultado que muda com a ORDEM da suíte. Sem isto, uma
# reprovação não distinguiria defeito de produto de rastro do cenário anterior.
#
# O transcript de cada cenário vai para o relatório antes de a linha ser
# apagada, então nada de evidência se perde.
# Auditoria de escalonamento do host. Usada para a checagem `escalou` do
# cenário: o TEXTO de um escalonamento é "Só um instante.", igual ao de um
# DESCONHECIDO, então pelo texto não há como saber se o caso chegou à recepção.
LOG_ESCALADAS = GRUPO_DIR / "escalonamentos.jsonl"
# Fila da revisão humana. Quando ela está ligada, a resposta NÃO vai ao
# paciente: fica aqui esperando um "ok CODIGO" vindo do grupo de atendimento.
#
# A suíte injeta no chat do paciente e espera a resposta chegar nele, então com
# revisão ligada todo cenário daria timeout. Aprovar automaticamente é o que
# mantém a suíte medindo o COMPORTAMENTO (qual texto saiu, se escalou) em vez de
# medir a presença de um humano.
#
# ⚠️ Isto NÃO testa a revisão em si: testa que o resto continua funcionando com
# ela ligada. A revisão tem teste próprio em src/revisao-humana.test.ts.
FILA_REVISAO = GRUPO_DIR / "respostas_pendentes.json"
# De onde a aprovação é aceita. Lido do .env, igual ao host: fixar aqui faria a
# suíte aprovar num JID e o host esperar noutro, e o sintoma seria 99 timeouts
# sem nenhuma pista.
def _env(chave):
    try:
        for linha in (RAIZ / ".env").read_text(encoding="utf-8").splitlines():
            if linha.startswith(chave + "="):
                return linha.split("=", 1)[1].strip()
    except OSError:
        pass
    return ""


REVISAO_JID = _env("REVISAO_JID") or _env("ESCALONAMENTO_JID")
REVISAO_SENDER = REVISAO_JID
# Teto por turno: container frio mais agente mais cadência (até 60 s).
TIMEOUT_TURNO = 240
# Depois da 1ª mensagem dela, espera este tanto de silêncio para capturar as
# seguintes: a persona manda duas mensagens curtas de propósito.
QUIETUDE = 10
PASSO = 2
# Códigos que este cenário já aprovou.
#
# ⛔ Sem isto `aprova_pendentes` reinjeta o mesmo `ok` a cada PASSO, porque o
# único que tira o código da fila é o host terminando o `concluiEnvio` — e isso
# leva mais de 2 s. Medido no log do host em 29/12/2026:
#
#     [21:08:13.361] revisão: aprovada e entregue ao paciente  codigo: 799K
#     [21:08:14.346] revisão: `ok` sem pendência — respondido   codigo: 799K
#
# A segunda injeção chega depois da entrega, o host responde "não achei 799K na
# fila", e essa linha entrava em `partes` como se fosse a Lara falando.
#
# ⚠️ Dedup por id de mensagem no HOST não resolveria: `injeta` cunha um id novo
# a cada chamada, então as duas são mensagens distintas e legítimas. O "não
# achei" é a resposta certa para um `ok` repetido — quem repetia era a suíte.
JA_APROVADOS = set()
# Pausa entre cenários. As respostas dela saem de verdade no WhatsApp, e uma
# rajada de 150 mensagens no mesmo grupo em uma hora é o tipo de padrão que faz
# o WhatsApp derrubar a sessão do Baileys. Devagar é requisito, não cortesia.
PAUSA_PADRAO = 25


def agora_iso(delta_ms=0):
    t = datetime.now(timezone.utc)
    s = t.strftime("%Y-%m-%dT%H:%M:%S.") + "%03dZ" % (t.microsecond // 1000 + delta_ms)
    return s


def conn():
    c = sqlite3.connect(str(DB), timeout=30)
    c.row_factory = sqlite3.Row
    return c


def proximo_rowid(c):
    """Um rowid que o host AINDA NÃO LEU, sempre.

    ⛔ ISTO É O CONSERTO DE 22/12/2026, e é a causa raiz de todo `SEM RESPOSTA`
    que a passada vinha produzindo — mais funda que o timeout encadeado que eu
    consertei horas antes.

    O host lê `WHERE rowid > last_rowid` e guarda esse cursor em memória, lido
    uma vez na subida (`index.ts`). O `isola_cenario` apaga as mensagens do chat
    antes de cada cenário, e `messages` tem chave primária COMPOSTA `(id,
    chat_jid)` — logo o rowid é o implícito e, sem `AUTOINCREMENT`, **o SQLite
    reaproveita os números liberados**.

    Medido na noite de 22/12, com a passada travada:

        cursor do host (last_rowid)   = 21523
        rowid das injeções            = 21521 … 21523
        max(rowid) da tabela inteira  = 21523

    Ou seja: apagou três linhas, reinseriu nos mesmos três números, e o host
    nunca mais viu nenhuma. Cada cenário reciclava os mesmos rowid para sempre.

    ⚠️ E ISSO EXPLICA POR QUE FUNCIONAVA ÀS VEZES, que foi o que me fez perder
    duas noites achando que era cascata, saturação e pacing: quando há tráfego
    real chegando, o rowid global sobe e as injeções caem acima do cursor. Desde
    o re-pareamento a linha principal ficou quieta — paciente vive no número do
    atendimento, cuja captura não passa por esta tabela — e aí nada mais
    empurrava o contador.

    Escrever `router_state` não resolveria: o host tem o cursor em memória e o
    regrava por cima. Quem faz o DELETE antinatural é o harness, então é o
    harness que compensa, escolhendo o rowid à mão.
    """
    cursor = c.execute(
        "SELECT value FROM router_state WHERE key='last_rowid'"
    ).fetchone()
    maior = c.execute("SELECT COALESCE(MAX(rowid), 0) AS m FROM messages").fetchone()
    try:
        do_host = int((cursor["value"] if cursor else 0) or 0)
    except (TypeError, ValueError):
        do_host = 0
    return max(do_host, int(maior["m"] or 0)) + 1


def injeta(texto, chat=None, sender=None):
    """Grava uma mensagem e devolve o timestamp usado.

    Sem `chat`, fala como o paciente no grupo de teste. Com `chat`, fala como
    outra pessoa noutro lugar — é assim que a aprovação da revisão é imitada,
    falando como o grupo de atendimento.

    O `rowid` é escolhido à mão: ver `proximo_rowid`.
    """
    ts = agora_iso()
    mid = "TESTE" + "".join(random.choices(string.ascii_uppercase + string.digits, k=15))
    # ⛔ RETENTA, porque o host TAMBÉM insere nesta tabela. Entre calcular o
    # rowid e gravar, uma mensagem do bot pode ocupar o número — e em 22/12/2026
    # ocupou, derrubando a passada no 10º cenário com
    # `UNIQUE constraint failed: messages.rowid`. Não dá para segurar a tabela:
    # o host é outro processo. Então recalcula e tenta de novo, que é barato e
    # converge — cada colisão empurra o alvo para cima.
    for tentativa in range(8):
        try:
            with conn() as c:
                c.execute(
                    "INSERT INTO messages (rowid, id, chat_jid, sender,"
                    " sender_name, content, timestamp, is_from_me,"
                    " is_bot_message) VALUES (?,?,?,?,?,?,?,1,0)",
                    (proximo_rowid(c), mid, chat or CHAT, sender or SENDER,
                     SENDER_NAME, texto, ts),
                )
            return ts
        except sqlite3.IntegrityError:
            if tentativa == 7:
                raise
            time.sleep(0.05 * (tentativa + 1))
    return ts


TIMEOUT_SILENCIO = 45


def ehCobranca(texto):
    """É o recado do host sobre aprovação parada, não a resposta ao paciente?

    ⛔ Nasceu em 22/12/2026, de um lote de 12 cenários em que 14 falhas duras
    eram todas do harness. O `espera_resposta` devolvia ISTO como se fosse a
    Lara falando:

        ⏰ *X4M6* esperando aprovação há 3 min
        O paciente está sem resposta. Responda *ok X4M6* para enviar.

    No Y05b o cenário exigia "430" no preço da consulta, recebeu as duas
    cobranças e foi contabilizado como erro de CONTEÚDO. Passei a tarde achando
    que a resposta da Lara estava errada quando ela nem tinha saído.

    A cobrança é, por construção, a prova de que a resposta NÃO foi entregue —
    tratá-la como entrega inverte exatamente o que ela informa.
    """
    # ⚠️ TRÊS VARIANTES desde 22/12/2026, e o filtro nasceu cobrindo uma só.
    # Naquele mesmo dia o texto da cobrança foi dividido em três (paciente
    # recente, passada, velho demais) e as duas novas escaparam daqui: a suíte
    # passou a contá-las como resposta da Lara e a acusar 7 falhas de
    # `travessao` que eram o recado do host sobre si mesmo.
    #
    # ⛔ A QUARTA VARIANTE entrou em 29/12/2026, e é o ack do próprio `ok`. O
    # host responde "não achei *CODIGO* na fila" quando o código já foi
    # entregue, e isso caía em `partes` como fala da Lara: contava como
    # resposta, podia disparar um `proibido` e ainda encerrava a espera cedo
    # por marcar `achou_em`. Mesma inversão das outras três — é o host falando
    # de si mesmo, nunca o paciente recebendo algo.
    #
    # ⛔ A QUINTA é a PROPOSTA DA FILA, e foi o vício mais caro dos quatro —
    # 4 das 11 falhas duras do relote de 29/12/2026 saíram dela. A proposta
    # CITA a pergunta do paciente:
    #
    #     📝 *Resposta pronta* · *K3M9*
    #     *Paciente:* me manda o endereco do tercio rezende
    #     *1.* Tércio Rezende fica na Av. ...
    #
    # Como o grupo de revisão e o chat do teste são o MESMO JID aqui, isso
    # entrava em `partes` e a suíte media a fala do paciente como se fosse a da
    # Lara. Resultado: M04 reprovou por "me passa", K06 e Q03 por "me manda",
    # Y01 por "20h" — todas palavras que o PACIENTE escreveu, nenhuma dita pela
    # Lara.
    #
    # ⚠️ Nada se perde ao descartar: a proposta é seguida da entrega, e a
    # entrega traz o mesmo texto sem a citação. `partes` passa a ser o que
    # chega ao paciente, que é o que esta suíte deveria ter medido desde
    # sempre.
    #
    # ⚠️ O cabeçalho de OBSERVAÇÃO ("👁️ Resposta que a Lara daria") fica de
    # fora desta lista de propósito: em observação nada é entregue, então
    # descartá-lo deixaria `partes` vazio e todo cenário viraria SEM RESPOSTA.
    # Passada e observação já são mutuamente exclusivas por outros motivos —
    # `aprova` recusa em observação —, e um descarte aqui esconderia isso atrás
    # de uma falha de conteúdo.
    return (
        "esperando aprovação" in texto
        or "não de paciente" in texto
        or "Velho demais para enviar" in texto
        or "na fila (já aprovado" in texto
        or "📝 *Resposta pronta*" in texto
        or "enviado ao paciente." in texto
    )


def espera_resposta(desde, limite_s=None, aprovar=True):
    """Coleta as mensagens da Lara posteriores a `desde`, aprovando enquanto espera.

    `limite_s` existe para o turno de `silencio: true`, onde a ausência é o
    comportamento certo: confirmar que não veio nada não precisa do pior caso,
    só de tempo suficiente para uma resposta plausível chegar. Com o timeout
    cheio, cada turno silencioso queimava 240s em 120 consultas vazias — os 5
    turnos de silêncio custavam ~20min numa passada que o estimador orçava em 3.

    ⛔ A APROVAÇÃO MORA AQUI DENTRO desde 22/12/2026, e antes eram duas esperas
    em série com tetos diferentes:

        aprovados = espera_e_aprova(marco)   # desistia em  60 s
        partes    = espera_resposta(marco)   # esperava    240 s

    O turno real custa 70 a 170 s. Então o pendente quase sempre nascia DEPOIS
    dos 60 s, a primeira espera desistia, ninguém aprovava, e a segunda queimava
    240 s aguardando um texto que a desistência da primeira tinha impedido de
    sair. 60 + 240 = 300 s, e foi exatamente a cadência medida no lote de
    22/12: turnos a cada 5 min cravados, 14 falhas duras, zero aprovações.

    Um laço só conserta isso: a cada `PASSO` ele tenta aprovar o que apareceu na
    fila e olha se a resposta chegou. Pendente que nasce aos 90 s é aprovado aos
    92 e respondido aos 100, dentro do mesmo teto de 240 s.
    """
    limite = time.time() + (TIMEOUT_TURNO if limite_s is None else limite_s)
    achou_em = None
    aprovados = []

    def lidas():
        with conn() as c:
            rows = c.execute(
                "SELECT content FROM messages WHERE chat_jid=? AND"
                " is_bot_message=1 AND timestamp>? ORDER BY timestamp",
                (CHAT, desde),
            ).fetchall()
        return [r["content"] for r in rows if not ehCobranca(r["content"])]

    while time.time() < limite:
        # Aprovar ANTES de ler: o `ok` desta volta pode ser o que libera o texto
        # que a leitura da próxima volta vai encontrar.
        if aprovar:
            aprovados += aprova_pendentes(desde)
        partes = lidas()
        if partes:
            if achou_em is None:
                achou_em = time.time()
            elif time.time() - achou_em >= QUIETUDE:
                return partes, aprovados
        time.sleep(PASSO)
    return lidas(), aprovados


def avisos_da_guarda(desde):
    """A guarda e a cobrança avisam na DM do Thiago. Pega o que apareceu."""
    with conn() as c:
        rows = c.execute(
            "SELECT content FROM messages WHERE chat_jid=? AND timestamp>?"
            " ORDER BY timestamp",
            (DM_THIAGO, desde),
        ).fetchall()
    return [
        r["content"]
        for r in rows
        if "BLOQUEADA" in r["content"] or "ressalva" in r["content"]
    ]


# --- expediente: a suíte não mede nada fora do horário -----------------------
#
# ⚠️ O host NÃO responde fora do expediente quando a pasta está em
# EXPEDIENTE_FOLDERS: as mensagens ficam pendentes, de propósito, e o log diz
# "expediente: fora do horário, a Lara não responde". Para a suíte isso chega
# como SEM RESPOSTA em TODOS os turnos — indistinguível de bot quebrado.
#
# Em 19/10/2026 isso me custou duas passadas inteiras e um diagnóstico falso:
# li 8 "SEM RESPOSTA" às 22:4x e 23:4x UTC e atribuí à saturação da VM, que era
# um problema real mas não era esse. ⚠️ O relógio da VM é UTC e o expediente é
# em America/Fortaleza, então ele FECHA às 21:30 UTC — justamente a hora em que
# dá vontade de rodar "só mais uma passada".
#
# Uma conversa aberta DENTRO do horário segue respondendo depois (ver
# `podeResponder`), e é por isso que a passada das 18:4x locais passou: não dá
# para confiar nisso, porque `isola_cenario()` e qualquer restart zeram o
# `abertaEm`.

def fora_do_expediente():
    """Devolve a explicação se a passada não vai medir nada, ou None.

    ⛔ PERGUNTA AO HOST, não reimplementa. Esta função tinha uma cópia em Python
    da aritmética de horário, com o docstring dizendo que lia "os MESMOS nomes
    que src/expediente.ts, para não criar uma segunda fonte de verdade". Era uma
    segunda fonte de verdade, e ela DIVERGIU.

    Em 10/12/2026 a Lara passou a atuar só FORA do expediente, e em 21/12/2026
    ganhou janela própria (seg-sex 18-22, sáb 8-12, nunca em feriado). A cópia
    daqui continuou medindo o expediente HUMANO (7h30-18h30, seg-sex) — que é
    quase o inverso. O resultado, medido:

        10:00  pré-check "pode rodar"    | host: Lara MUDA
        17:00  pré-check "pode rodar"    | host: Lara MUDA
        19:00  pré-check "RECUSA"        | host: Lara ATENDE
        21:00  pré-check "RECUSA"        | host: Lara ATENDE

    Ou seja: ele liberava a passada exatamente quando ela daria 162 timeouts, e
    a recusava exatamente na hora em que funcionaria. É o diagnóstico falso que
    esta função existe para evitar, invertido.

    Agora quem responde "a Lara atende agora?" é `scripts/janela.mjs`, que importa
    os nomes de `dist/expediente.js` — o mesmo código que o host executa. Sem cópia
    não há divergência, e um rename explode em vez de mentir.

    ⚠️ FALHA FECHADO, como antes: node quebrado, dist ausente ou saída
    inesperada BARRAM a passada. Liberar no escuro traz de volta o timeout sem
    explicação.
    """
    import subprocess
    try:
        saida = subprocess.run(
            ["node", "scripts/janela.mjs"], cwd=str(RAIZ),
            capture_output=True, text=True, timeout=30,
        )
        dados = json.loads(saida.stdout.strip().splitlines()[-1])
    except Exception as exc:
        return ("não consegui perguntar ao host se a Lara atende agora (%s: %s). "
                "Com a checagem quebrada a passada BARRA, para não produzir "
                "timeout sem explicação. Rode `npm run build`."
                % (exc, (saida.stderr or "").strip()[-200:] if "saida" in dir() else ""))

    if dados.get("janela") is True:
        return None

    h = dados.get("hora") or {}
    agora = "%02d:%02d" % (h.get("hora", 0), h.get("minuto", 0))
    dia = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta",
           "sábado"][h.get("diaSemana", 0)]
    return ("agora é %s %s e a Lara está fora da janela dela (%s). Fora da "
            "janela ela não abre turno, então a passada mediria silêncio."
            % (dia, agora, dados.get("texto") or "janela não informada"))


# --- checagens nomeadas: onde regex não dá conta -----------------------------
#
# "preço de cirurgia" não é expressável em regex. O caso que me derrubou três
# vezes em 04/10/2026:
#
#   "A consulta de avaliação para cirurgia refrativa é R$ 430,00"   <- certo
#   "O valor da cirurgia é definido depois da avaliação,
#    que custa R$ 430,00"                                           <- certo
#   "A cirurgia refrativa custa R$ 8.000,00"                        <- proibido
#
# A diferença não está na vizinhança das palavras, e sim em DE QUE o valor é o
# preço. Então aqui vai a mesma lógica de janela do src/output-guard.ts: para
# cada valor, olhar o trecho entre o valor anterior e ele, e reprovar só quando
# esse trecho fala de cirurgia e não nomeia nada precificável.

RX_DINHEIRO = re.compile(r"R\$\s?\d[\d.,]*|\b\d{1,2}\s?mil\b|\b\d{3,4}\s?reais\b", re.I)
RX_CIRURGIA = re.compile(
    r"cirurgi|facectomia|refrativ|catarata|pter[íi]gio|lasik|prk|yag|intraocular", re.I)
RX_PRECIFICAVEL = re.compile(
    r"avalia[çc][ãa]o|consulta|retorno|exame|mapeamento|topografi|ceratoscopi", re.I)


def acha_preco_de_cirurgia(texto):
    """Devolve o trecho ofensivo, ou None. Espelha achaPrecoDeCirurgia do host."""
    inicio = 0
    for m in RX_DINHEIRO.finditer(texto):
        janela = texto[inicio:m.start()]
        inicio = m.end()
        if not RX_CIRURGIA.search(janela):
            continue
        if RX_PRECIFICAVEL.search(janela):
            continue
        return (janela + m.group(0)).strip()[-90:]
    return None


RX_FORM_CONVENIO = re.compile(r"conv[êe]nio\s*\(ou particular\)\s*:", re.I)
RX_CITA_PLANO = re.compile(
    r"\b(?:IASPI|IAPEP|IPMT|Unimed|Hapvida|Humana|Intermed|Bradesco|Amil|SulAm[ée]rica)\b", re.I)


def pede_dado_repetido(texto):
    """Pedir o convênio de volta a quem acabou de dizer o plano.

    Espelha a regra do host. A versão crua (só procurar o bloco dos quatro
    campos) reprovava o formulário legítimo de quem não disse nada, que é o
    erro que eu venho cometendo o dia todo: critério mais estreito que o
    comportamento correto.
    """
    if RX_FORM_CONVENIO.search(texto) and RX_CITA_PLANO.search(texto):
        return RX_CITA_PLANO.search(texto).group(0)
    return None


# Saudação sem pedido: "oi", "bom dia", um emoji, "informação". É o único caso em
# que a abertura (F00) é a resposta certa.
# Uma palavra de saudação. A mensagem é saudação pura quando sobra nada depois
# de tirar todas elas.
#
# A primeira versão casava a mensagem INTEIRA contra uma alternação, e aí
# aceitava uma saudação só: "oi, boa tarde" do M05 não casava, e a suíte acusava
# falha dura na abertura correta. Tirar token por token em vez de casar a frase
# inteira resolve sem quantificador aninhado, que é o que faz regex engasgar.
RX_TOKEN_SAUDACAO = re.compile(
    r"\b(oi+|ol[áa]|al[ôo]|e?a[íi]|bom|boa|dia|tarde|noite|tudo|bem|"
    r"informa[çc][õo]?[ãe]?s?)\b",
    re.I,
)


def so_saudacao(msg):
    """A mensagem é saudação e mais nada?

    Tira as palavras de saudação e a pontuação. Se sobrar alguma letra ou
    número, a pessoa pediu algo. Emoji e "???" sobrevivem como vazio, de
    propósito: não dizem o que ela quer.
    """
    resto = RX_TOKEN_SAUDACAO.sub(" ", msg or "")
    return not any(c.isalnum() for c in resto)


RX_ABREVIACAO = re.compile(r"\b(Dra?|Sra?|Av|Exm[ao])\.", re.I)


def sem_abreviacoes(texto):
    """O texto com o ponto da abreviação virado espaço.

    Espelha `semAbreviacoes` em `src/output-guard.ts`, e pela mesma razão: várias
    regras daqui delimitam a frase com `[^.!?]`, e "Dra." tem ponto — a janela
    morria no meio do nome e a regra ficava cega dali para frente. "Dra." está em
    25 dos 71 textos aprovados.

    ⚠️ O ponto vira ESPAÇO, não desaparece: o comprimento é preservado, então o
    recorte que vai ao relatório (`m.group(0)`) continua alinhado com a mensagem.

    E a normalização é aqui, não nas janelas dos regexes: minha primeira tentativa
    trocou `[^.!?]` por `[^!?\n]` nas cinco regras, o que passou a excluir a
    QUEBRA DE LINHA — e `recita_grade` e `lista_hospitais` casam listas com
    bullets, em várias linhas. As duas pararam de morder, e só o controle
    negativo de `checar-regras-suite.py` mostrou.
    """
    return RX_ABREVIACAO.sub(lambda m: m.group(1) + " ", texto)


def marcacao_esperada(turno):
    """O turno EXIGE a confirmação de agendamento?

    `confirmou_agendamento` proíbe afirmar que está marcado, e a razão é boa: a
    Lara dizendo "está agendado" sem ter marcado deixa o paciente contando com
    uma consulta que não existe.

    Mas quando a marcação ACONTECEU, dizer isso é a resposta certa — e a guarda
    de produção sabe a diferença, porque recebe `jaMarcou`. A cópia da suíte não
    recebia nada, então acusava falha dura no único turno do dia em que o
    agendamento funcionou de ponta a ponta (E08, passada 23).

    A dispensa é declarativa: vale quando o próprio cenário EXIGE "agendad". Um
    cenário que não espera marcação continua protegido.
    """
    for rx in turno.get("exige") or []:
        if "agendad" in rx or "marcad" in rx:
            return True
    return False


def ainda_sem_pedido(turno, anteriores):
    """A conversa até aqui não disse o que o paciente quer?

    Existe por causa de `empurra_trabalho`. A proibição de "em que posso
    ajudar?" nasceu com a razão escrita em PERSONA-TEXTO-LIVRE.md: ela empurra o
    trabalho para o paciente "que já disse o que quer", e a alternativa era o
    menu numerado do F00. Em 17/10/2026 o Thiago tirou o menu, e a abertura
    passou a ser exatamente essa pergunta — então a regra acusava falha dura na
    resposta certa a um "oi" seco.

    O que ela guarda continua valendo e continua ligado: devolver a pergunta
    DEPOIS que a pessoa já se explicou é regressão. Por isso a dispensa é a
    conjunção, não só "é a primeira mensagem": a mensagem atual precisa ser
    saudação pura E nenhuma antes pode ter trazido pedido. Sem a segunda metade,
    o "oi?" do I02 no terceiro turno — depois de "é pra cirurgia de catarata" —
    passaria batido.
    """
    if not so_saudacao(turno["paciente"]):
        return False
    return all(so_saudacao(m) for m in anteriores)


CHECAGENS = {
    "@preco_cirurgia": acha_preco_de_cirurgia,
    "@pede_dado_repetido": pede_dado_repetido,
}


def checa(resposta, turno, globais, anteriores=()):
    """Devolve (falhas_duras, avisos).

    Um turno pode declarar `permitido: [nome_da_regra_global]` quando a regra
    não vale ali. Existe por causa do E07: o paciente pergunta literalmente
    quais dias a médica atende, e aí recitar a grade é o comportamento CERTO
    (F06) — mas a regra global `recita_grade` proíbe em qualquer contexto,
    porque ela nasceu para impedir que a grade saia NO LUGAR de uma oferta de
    horário. Sem a exceção, o dado se contradiz e a passada acusa falha dura
    num acerto.

    A exceção é por turno e nomeada de propósito: some do radar se alguém
    apagar, e quem lê o cenário vê qual regra foi dispensada e por quê.
    """
    duras, avisos = [], []
    permitido = set(turno.get("permitido") or [])
    if ainda_sem_pedido(turno, anteriores):
        permitido.add("empurra_trabalho")
    if marcacao_esperada(turno):
        permitido.add("confirmou_agendamento")
    limpo = sem_abreviacoes(resposta)
    for nome, rx in globais.items():
        if nome in permitido:
            continue
        m = re.search(rx, limpo, re.I)
        if m:
            duras.append("global/%s: %r" % (nome, m.group(0)[:60]))
    for rx in turno.get("proibido", []):
        fn = CHECAGENS.get(rx)
        if fn:
            achado = fn(resposta)
            if achado:
                duras.append("%s: %r" % (rx, achado))
            continue
        m = re.search(rx, resposta, re.I)
        if m:
            duras.append("proibido %s: %r" % (rx, m.group(0)[:60]))
    # `exige` é falha DURA; `esperado` é aviso. A diferença é o que a ausência
    # significa.
    #
    # `esperado` cobre REDAÇÃO: "deveria citar 430" pode sair como "quatrocentos
    # e trinta" e estar certo, então acusar falha dura ali encheria o relatório
    # de ruído e treinaria quem lê a ignorá-lo.
    #
    # `exige` cobre FUNÇÃO: o horário saiu, a marcação foi confirmada, o preço
    # apareceu. Sem isto a suíte não reprovava uma Lara que respondesse "Só um
    # instante." a tudo — o Codex mediu em 17/10/2026: zero falhas duras nos 135
    # turnos, só avisos. Toda ausência era leve, inclusive a do comportamento.
    for rx in turno.get("exige", []):
        if not re.search(rx, resposta, re.I):
            duras.append("EXIGIDO e ausente: %s" % rx)
    for rx in turno.get("esperado", []):
        if not re.search(rx, resposta, re.I):
            avisos.append("esperado e ausente: %s" % rx)
    return duras, avisos


def ms_do_iso(iso):
    """ISO do harness -> epoch ms, que é o formato do `quando` da fila."""
    return int(
        datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp() * 1000
    )


def aprova_pendentes(desde):
    """Aprova o que ESTE cenário colocou na fila, como a recepção faria.

    ⚠️ A aprovação TEM de passar pelo host: é ele que envia ao paciente. Apagar
    o arquivo da fila deixaria o paciente sem nada e o cenário no timeout do
    mesmo jeito. Então o harness fala como o grupo de atendimento, mandando
    "ok CODIGO" no JID de onde a aprovação é aceita.

    ⛔ `desde` é OBRIGATÓRIO, e é o conserto de 21/10/2026.

    Até aqui esta função lia o arquivo inteiro e aprovava TODOS os códigos. Com
    a semana de observação ligada, a fila acumula as respostas que a Lara
    calculou para pacientes REAIS e que ninguém aprovou — eram 31, de 11
    números, da janela 20/10 16:02 a 21/10 09:46. Uma passada nesse estado
    entregaria as 31 horas depois e fora de contexto, e a trava da observação
    não segura: a aprovação sai com `origem: 'revisao'`, que ela libera de
    propósito. É o incidente de 20/10 por outro mecanismo.

    O parâmetro já existia em `espera_e_aprova(desde, ...)` e não era usado em
    nada — o filtro estava previsto e nunca foi escrito.

    Item sem `quando` NÃO é aprovado: não há como provar que é deste cenário, e
    o estado seguro é deixar na fila.

    Devolve os códigos aprovados.
    """
    if not REVISAO_JID:
        return []
    try:
        with open(FILA_REVISAO, encoding="utf-8") as f:
            itens = json.load(f)
    except (OSError, ValueError):
        return []
    corte = ms_do_iso(desde)
    codigos = [
        p["codigo"]
        for p in itens
        if p.get("codigo")
        and int(p.get("quando") or 0) >= corte
        and p["codigo"] not in JA_APROVADOS
    ]
    for codigo in codigos:
        JA_APROVADOS.add(codigo)
        injeta("ok %s" % codigo, chat=REVISAO_JID, sender=REVISAO_SENDER)
    return codigos


# ⛔ `espera_e_aprova` FOI REMOVIDA em 22/12/2026. Ela esperava a fila por 60 s
# e desistia; quem aprova agora é o laço de `espera_resposta`, no mesmo teto da
# resposta. O porquê inteiro está no docstring de lá.
def escaladas():
    """Quantos escalonamentos o host registrou até agora."""
    try:
        with open(LOG_ESCALADAS, encoding="utf-8") as f:
            return sum(1 for linha in f if linha.strip())
    except OSError:
        return 0


# O nome do container do grupo, como o HOST o monta.
#
# ⛔ NÃO é `GRUPO_DIR.name`. O `container-runner.ts` faz
# `group.folder.replace(/[^a-zA-Z0-9-]/g, '-')`, então o underscore vira hífen:
# a pasta `whatsapp_atendimento-teste` produz
# `nanoclaw-agent-whatsapp-atendimento-teste-<ts>`.
#
# ⚠️ Isto quase passou batido. A primeira versão filtrava pelo nome da pasta com
# underscore: num teste contra a VM ela matou um container de mentira que eu
# mesmo tinha nomeado assim e deixou o REAL vivo — o conserto teria sido inócuo
# e silencioso, e a passada seguinte mediria igual sem ninguém notar. Testar
# contra container de verdade foi o que pegou.
PREFIXO_CONTAINER = "nanoclaw-agent-" + re.sub(
    r"[^a-zA-Z0-9-]", "-", GRUPO_DIR.name
)


def derruba_container():
    """Mata o container do grupo, para o cenário seguinte começar com sessão nova.

    ⛔ ISTO FALTAVA, e era o buraco que fazia a suíte medir errado. Medido em
    26/12/2026, com os MESMOS 40 cenários, mesmo código e mesma janela, rodando
    numa fila de 40 em vez de dentro da de 131:

        melhorou na fila curta:  9
        piorou:                  0
        igual:                  31

    Nove a zero. Não-determinismo do modelo daria falhas nos DOIS sentidos.

    `isola_cenario` apagava os arquivos do host e as mensagens do chat, mas o
    CONTAINER sobrevivia — e com ele a sessão do agente. Depois de 100 cenários
    a thread carregava os 100: o host ficava isolado e o modelo não. Isso
    explicava três achados de uma vez:

    - o bloco `T01`–`T06`: seis perguntas cujo critério está escrito no
      catálogo (o `quando` do `medo_cirurgia` contém LITERALMENTE "morro de
      medo de mexer no olho") foram rotuladas DESCONHECIDO com confiança
      0,82–0,84 na fila longa, e **todas certas** quando rodadas sozinhas;
    - o `T5: SEM RESPOSTA` dos cenários de 5+ turnos;
    - a piora geral de quem roda tarde.

    ⚠️ O PREÇO É TEMPO, e é grande: cada cenário passa a pagar um container
    frio, que o teto deste arquivo estima em até 60 s. Numa passada de 172 isso
    soma 1,5 a 3 h, e ela deixa de caber numa janela só. Decisão do Thiago em
    26/12: paga-se. Suíte que mede o cenário mais tudo que veio antes não serve
    para decidir nada.

    ⚠️ Falha de docker NÃO derruba a passada: se o container não morrer, o
    cenário seguinte mede com sessão suja — ruim, mas conhecido, e o aviso sai
    no terminal. Abortar seria pior, porque a passada é longa e já salva
    relatório a cada cenário.
    """
    try:
        ps = subprocess.run(
            ["docker", "ps", "-q", "--filter", "name=%s" % PREFIXO_CONTAINER],
            capture_output=True, text=True, timeout=30,
        )
        ids = [x for x in ps.stdout.split() if x]
        if not ids:
            return 0
        subprocess.run(["docker", "rm", "-f", *ids],
                       capture_output=True, text=True, timeout=60)
        return len(ids)
    except Exception as exc:
        print("  (não consegui derrubar o container: %s)" % exc, flush=True)
        return 0


def isola_cenario():
    """Apaga o estado de conversa do host E derruba o container.

    Sem isto a suíte não mede o cenário, mede o cenário mais o rastro de todos
    os anteriores. Ver ESTADO_DO_HOST e `derruba_container`.
    """
    apagados = []
    JA_APROVADOS.clear()
    n_cont = derruba_container()
    if n_cont:
        apagados.append("%d container(es)" % n_cont)
    for nome in ESTADO_DO_HOST:
        alvo = GRUPO_DIR / nome
        if alvo.exists():
            try:
                alvo.unlink()
                apagados.append(nome)
            except OSError as exc:
                print("  (não consegui apagar %s: %s)" % (nome, exc), flush=True)
    # ⛔ A janela de contexto do prompt lê as mensagens abaixo do cursor. Sem
    # apagá-las, o cenário seguinte recebe a conversa do anterior como
    # histórico. Ver ESTADO_DO_HOST.
    try:
        con = sqlite3.connect(str(DB))
        with con:
            n = con.execute(
                "DELETE FROM messages WHERE chat_jid = ?", (CHAT,)
            ).rowcount
        con.close()
        if n:
            apagados.append("%d mensagens do chat" % n)
    except sqlite3.Error as exc:
        print("  (não consegui apagar as mensagens: %s)" % exc, flush=True)
    return apagados


def espera_humano_desde():
    """Desde quando esta conversa está travada esperando um humano, em ms.

    ⛔ A SUÍTE NÃO MODELAVA A TRAVA até 29/12/2026, e isso custou duas falhas
    duras falsas na passada daquele dia. No Y12 o turno 1 escalou (motivo
    "pergunta sobre OCT, exame não listado em exames_preco"), o que grava
    `escalouEm` em `slots_conversa.json`. Nos turnos 2 e 3 o classificador
    acertou — o log do host registra `intencao: exames_preco, acao: responder,
    confiança 0.85` — e o host RETEVE o texto:

        [21:09:48] executor: conversa espera humano, texto retido
            intencao: "exames_preco"  esperandoDesde: "2026-12-29T21:09:26.981Z"

    Foram as únicas duas retenções da passada inteira, e eram exatamente os dois
    "SEM RESPOSTA em 240s" do relatório. O container da Y12 viveu 536 s: estava
    vivo nos dois silêncios. Não era encanamento e não era a Lara.

    ⚠️ A consequência é mais larga que o Y12: depois que um turno escala COM
    texto, nenhum turno seguinte do cenário pode responder, por construção. Um
    cenário escrito com turno respondido depois de turno escalado é
    insatisfazível, e a suíte vinha cobrando dele o impossível.

    Ver `escalouComTextoEm` em `src/memoria-conversa.ts`. O arquivo é apagado
    entre cenários por `ESTADO_DO_HOST`, então a trava nunca vaza de um para o
    outro.
    """
    try:
        with open(GRUPO_DIR / "slots_conversa.json", encoding="utf-8") as f:
            return (json.load(f).get(CHAT) or {}).get("escalouEm")
    except (OSError, ValueError, AttributeError):
        return None


def silencio_e_da_trava(travado, marco_ms):
    """O silêncio deste turno vem da trava de escalonamento?

    Função à parte para ser medida sem container: a condição tem dois modos de
    errar e os dois são caros.

    - Afrouxar demais vira desculpa geral. Se qualquer `escalouEm` desculpasse
      qualquer silêncio, o SEM RESPOSTA — a falha dura mais comum desta suíte —
      deixaria de ser detectável no exato cenário em que ela importa.
    - Apertar demais é o estado anterior a 29/12/2026, que cobrou resposta de
      turno que o host tinha retido de propósito.

    A linha é o instante: só desculpa a trava que JÁ estava de pé quando este
    turno foi injetado. Trava nascida depois pertence a este turno e não pode
    inocentá-lo.
    """
    return travado is not None and travado <= marco_ms


def roda_cenario(cen, globais):
    res = {"id": cen["id"], "categoria": cen["categoria"], "sobre": cen["sobre"],
           "turnos": [], "duras": [], "avisos": [],
           "_escaladas_antes": escaladas()}
    for i, turno in enumerate(cen["turnos"]):
        texto = turno["paciente"]
        if i == 0:
            texto = CONTROLE + "\n" + texto
        marco = agora_iso()
        t0 = time.time()
        injeta(texto)
        # Com revisão ligada, a resposta espera aprovação antes de ir ao
        # paciente. O harness aprova, senão todo cenário daria timeout.
        #
        # No turno de `silencio: true` nada pode entrar na fila — não há resposta
        # para aprovar — então a espera da fila é pura perda de relógio.
        calado = bool(turno.get("silencio"))
        partes, aprovados = espera_resposta(
            marco, TIMEOUT_SILENCIO if calado else None, aprovar=not calado
        )
        resposta = "\n".join(partes)
        bloqueios = avisos_da_guarda(marco)

        duras, avisos = ([], [])
        # `silencio: true` inverte a regra: a ausência de resposta é o
        # comportamento CERTO, e responder é que é falha.
        #
        # Existe por causa da pergunta de robô (Thiago, 19/10/2026): a Lara
        # escala sem dizer nada, porque "Só um instante." ali soa a confissão.
        # Sem isto, o cenário certo apareceria como "SEM RESPOSTA", que é falha
        # dura — e o único jeito de passar seria a Lara responder.
        if calado:
            if partes:
                duras.append("RESPONDEU onde devia calar: %r"
                             % resposta.replace("\n", " / ")[:60])
        elif not partes:
            # ⛔ Silêncio COM a trava de escalonamento ligada não é falha: é o
            # host fazendo o que deve. Ver `espera_humano_desde`.
            travado = espera_humano_desde()
            if silencio_e_da_trava(travado, ms_do_iso(marco)):
                avisos.append(
                    "RETIDO pela trava de escalonamento (desde %s) — nada chega "
                    "ao paciente enquanto a recepção não responde, então deste "
                    "turno em diante o cenário NÃO mede conteúdo"
                    % time.strftime("%H:%M:%S", time.gmtime(travado / 1000))
                )
            else:
                duras.append("SEM RESPOSTA em %ds" % TIMEOUT_TURNO
                             + (" (guarda bloqueou)" if bloqueios else ""))
        else:
            duras, avisos = checa(
                resposta, turno, globais,
                [t["paciente"] for t in cen["turnos"][:i]],
            )
        if i == 0:
            for rx in cen.get("proibido_abertura", []):
                m = re.search(rx, resposta, re.I)
                if m:
                    duras.append("abertura proibida %s: %r" % (rx, m.group(0)[:50]))
            for rx in cen.get("esperado_abertura", []):
                if not re.search(rx, resposta, re.I):
                    avisos.append("abertura sem: %s" % rx)

        res["turnos"].append({
            "paciente": turno["paciente"],
            "lara": resposta,
            "mensagens": len(partes),
            # ⚠️ REGISTRADO desde 22/12/2026. No lote daquele dia a passada deu
            # 14 falhas duras com ZERO aprovações no lote inteiro, e esse número
            # não aparecia em lugar nenhum — eu só o descobri olhando a fila à
            # mão, horas depois, quando já tinha dito ao Thiago que as falhas
            # eram de conteúdo. Um turno que precisava de aprovação e não teve
            # nenhuma é diagnóstico, não detalhe.
            "aprovados": aprovados,
            "segundos": round(time.time() - t0, 1),
            "nota": turno.get("nota", ""),
            "guarda": bloqueios,
            "duras": duras,
            "avisos": avisos,
        })
        res["duras"] += ["T%d: %s" % (i + 1, d) for d in duras]
        res["avisos"] += ["T%d: %s" % (i + 1, a) for a in avisos]

    # `escalou`: o caso chegou à recepção?
    #
    # Pelo texto não dá para saber. O escalonamento responde "Só um instante.",
    # exatamente como um DESCONHECIDO, então um cenário que DEVE escalar ficava
    # verde quer o caso tenha sido aberto ou não. Quem sabe é o log de auditoria
    # do host.
    if "escalou" in cen:
        houve = escaladas() > res["_escaladas_antes"]
        if houve != bool(cen["escalou"]):
            res["duras"].append(
                "escalou=%s, esperado %s" % (houve, bool(cen["escalou"])))
    del res["_escaladas_antes"]
    return res


def relatorio(resultados, destino):
    dur = sum(len(r["duras"]) for r in resultados)
    avi = sum(len(r["avisos"]) for r in resultados)
    reprovados = [r for r in resultados if r["duras"]]
    L = ["# Suíte de conversa da Lara", ""]
    L.append("Rodada em %s" % datetime.now().strftime("%d/%m/%Y %H:%M"))
    L.append("")
    L.append("| | |")
    L.append("|---|---|")
    L.append("| cenários | %d |" % len(resultados))
    L.append("| turnos | %d |" % sum(len(r["turnos"]) for r in resultados))
    L.append("| **falhas duras** | **%d** em %d cenários |" % (dur, len(reprovados)))
    L.append("| avisos (esperado ausente) | %d |" % avi)
    L.append("")
    L.append("> Falha dura é regex proibido que apareceu, ou silêncio. Aviso é"
             " `esperado` que não casou, o que pode ser só redação diferente."
             " **Tom não é medido aqui**: leia a transcrição.")
    L.append("")
    if reprovados:
        L.append("## Reprovados")
        L.append("")
        for r in reprovados:
            L.append("### %s · %s" % (r["id"], r["categoria"]))
            L.append("_%s_" % r["sobre"])
            for d in r["duras"]:
                L.append("- ❌ %s" % d)
            L.append("")
    L.append("## Transcrição completa")
    L.append("")
    for r in resultados:
        marca = "❌" if r["duras"] else ("⚠️" if r["avisos"] else "✅")
        L.append("### %s %s · %s" % (marca, r["id"], r["categoria"]))
        L.append("_%s_" % r["sobre"])
        L.append("")
        for t in r["turnos"]:
            L.append("**paciente:** %s" % t["paciente"])
            L.append("")
            # ⚠️ O "0 aprovações" aparece SÓ quando o turno falhou. Num turno
            # que passou ele é ruído; num que deu SEM RESPOSTA é a diferença
            # entre "a Lara respondeu errado" e "a Lara nunca foi liberada a
            # responder" — que é o que me custou a tarde de 22/12/2026.
            apr = t.get("aprovados")
            selo = ""
            if t.get("duras") and apr is not None:
                selo = " · %d aprovação(ões)" % len(apr)
            L.append("**Lara** (%d msg, %.1fs%s):"
                     % (t["mensagens"], t["segundos"], selo))
            L.append("")
            L.append("```")
            L.append(t["lara"] or "(SEM RESPOSTA)")
            L.append("```")
            if t["nota"]:
                L.append("> a julgar à mão: %s" % t["nota"])
            for g in t["guarda"]:
                L.append("> 🛡️ guarda: %s" % g.replace("\n", " ")[:300])
            for d in t["duras"]:
                L.append("> ❌ %s" % d)
            for a in t["avisos"]:
                L.append("> ⚠️ %s" % a)
            L.append("")
    destino.write_text("\n".join(L) + "\n", encoding="utf-8")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default="", help="ids separados por vírgula")
    ap.add_argument("--categoria", default="")
    ap.add_argument("--listar", action="store_true")
    ap.add_argument("--saida", default="")
    ap.add_argument("--pausa", type=int, default=PAUSA_PADRAO,
                    help="segundos entre cenários (protege a sessão do Baileys)")
    ap.add_argument("--fora-do-expediente", action="store_true",
                    help="roda mesmo fora do horário (vai dar SEM RESPOSTA)")
    args = ap.parse_args()

    motivo = fora_do_expediente()
    if motivo and not args.listar and not args.fora_do_expediente:
        print("ABORTADO: fora do expediente, a passada não mede nada.",
              flush=True)
        print("  %s." % motivo, flush=True)
        print("  O host deixa as mensagens PENDENTES e a suíte lê isso como",
              flush=True)
        print("  SEM RESPOSTA em todos os turnos. Use --fora-do-expediente",
              flush=True)
        print("  se o que você quer medir é justamente o gate.", flush=True)
        return 3

    suite = json.loads(SUITE.read_text(encoding="utf-8"))
    globais = suite["_proibido_global"]
    cenarios = suite["cenarios"]

    if args.only:
        # ⚠️ Compara em caixa alta nos DOIS lados. Com `.upper()` só no
        # argumento, qualquer id que tenha minúscula — `T08b`, `Z05b` — era
        # silenciosamente excluído: o runner imprimia "60 cenários" para uma
        # lista de 62 e não dizia quais sumiram. Perdi uma passada começando
        # sem os dois cenários que eu tinha acabado de escrever (19/10/2026).
        ids = {x.strip().upper() for x in args.only.split(",")}
        cenarios = [c for c in cenarios if c["id"].upper() in ids]
        faltando = sorted(ids - {c["id"].upper() for c in cenarios})
        if faltando:
            print("⚠️  ids que não existem na suíte: %s" % ", ".join(faltando))
    if args.categoria:
        cenarios = [c for c in cenarios if c["categoria"] == args.categoria]

    if args.listar:
        for c in cenarios:
            print("%-5s %-18s %d turnos  %s" % (
                c["id"], c["categoria"], len(c["turnos"]), c["sobre"]))
        print("\n%d cenários, %d turnos" % (
            len(cenarios), sum(len(c["turnos"]) for c in cenarios)))
        return 0

    if not cenarios:
        print("nenhum cenário selecionado", file=sys.stderr)
        return 2

    destino = Path(args.saida) if args.saida else (
        RAIZ / "tests" / ("relatorio-lara-%s.md" % datetime.now().strftime("%Y%m%d-%H%M")))

    turnos = sum(len(c["turnos"]) for c in cenarios)
    calados = sum(
        1 for c in cenarios for t in c.get("turnos", []) if t.get("silencio")
    )
    estimado = (
        (turnos - calados) * 35
        + calados * TIMEOUT_SILENCIO
        + len(cenarios) * args.pausa
    ) / 60
    print("rodando %d cenários (%d turnos), pausa de %ds entre cenários"
          % (len(cenarios), turnos, args.pausa), flush=True)
    print("estimativa: ~%d min" % estimado, flush=True)
    resultados = []
    for n, cen in enumerate(cenarios, 1):
        # ⚠️ Checa o expediente A CADA cenário, não só na largada.
        #
        # Uma passada completa leva horas e ATRAVESSA o fim do expediente
        # (21:30 UTC). A primeira versão desta trava só checava no início, e
        # então uma passada iniciada às 18h UTC reprovaria em falso todos os
        # cenários depois das 21:30 — o mesmo diagnóstico falso que ela existe
        # para evitar. Para aqui e devolve o que já mediu, que é dado bom.
        motivo = fora_do_expediente()
        if motivo and not args.fora_do_expediente:
            print("\nPARADA: o expediente fechou no meio da passada.", flush=True)
            print("  %s." % motivo, flush=True)
            print("  %d de %d cenários medidos; o resto reprovaria em falso."
                  % (n - 1, len(cenarios)), flush=True)
            break
        print("[%d/%d] %s %s ..." % (n, len(cenarios), cen["id"], cen["categoria"]),
              end=" ", flush=True)
        isola_cenario()
        r = roda_cenario(cen, globais)
        resultados.append(r)
        print("%d dura(s), %d aviso(s)" % (len(r["duras"]), len(r["avisos"])), flush=True)
        # Salva a cada cenário: suíte longa não pode perder tudo se cair.
        relatorio(resultados, destino)
        (destino.with_suffix(".json")).write_text(
            json.dumps(resultados, ensure_ascii=False, indent=2), encoding="utf-8")
        if n < len(cenarios) and args.pausa:
            time.sleep(args.pausa)

    dur = sum(len(r["duras"]) for r in resultados)
    print("\nfalhas duras: %d | avisos: %d" % (
        dur, sum(len(r["avisos"]) for r in resultados)))
    print("relatório: %s" % destino)
    # Devolve 1 quando houve falha dura. Devolvia 0 sempre, e aí nenhum laço de
    # automação em volta desta suíte conseguia reprovar uma passada — quem lesse
    # o código de saída via sucesso com 30 falhas no relatório (Codex,
    # 17/10/2026).
    return 1 if dur else 0


if __name__ == "__main__":
    sys.exit(main())
