#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Vagas livres na agenda da Dra. Marina (iClinic). SOMENTE LEITURA.

Calcula onde cabe um novo agendamento e devolve as melhores posições. NÃO marca,
NÃO desmarca, NÃO remarca — efetivar continua sendo da recepção (FAQ.md F12).

Este arquivo é a ÚNICA fonte da aritmética de agenda: janelas, durações, cota
Unimed e compactação. O FAQ descreve o que a Lara faz com o resultado; não repita
estes números lá.

Uso:
    iclinic_vagas.py --perfil particular-cirurgia
    iclinic_vagas.py --perfil unimed --dia 2026-10-20
    iclinic_vagas.py --perfil particular --dia 2026-10-20 --hora 10:00
    iclinic_vagas.py --perfil exame --dia 2026-10-20 --todas

Saída: texto legível + última linha JSON {"wakeAgent": false, "vagas": [...]}.
"""
import argparse
import json
import os
import re
import sys
from datetime import date, datetime, timedelta, timezone

import cnn

TZ = timezone(timedelta(hours=-3))                 # America/Fortaleza

DIAS_PT = ["segunda", "terça", "quarta", "quinta", "sexta", "sábado", "domingo"]

# ---------------------------------------------------------------- regras fixas
# 0=segunda ... 6=domingo. Dia ausente = não há consultório.
# ⛔ A JANELA DE ATENDIMENTO SAIU DAQUI (25/10/2026, migração para a CNN).
#
# Era `JANELAS = {0: ("08:00","12:00"), ...}` — a agenda da médica cravada em
# Python. Agora vem de `/executor-agenda/disponibilidade`, que devolve a grade
# livre JÁ com a configuração da agenda E as marcações subtraídas (conferido
# com uma marcação de teste em 24/10: 24 slots → 23 ao marcar → 24 ao
# cancelar).
#
# Não é só mover código: enquanto a janela morava aqui, mudar o horário de
# atendimento exigia lembrar de editar este dict. Em 24/10 isso quase produziu
# o pior caso — a CNN configurada num horário e a Lara oferecendo noutro.
#
# ⚠️ A dependência mudou de lugar, não sumiu: se a agenda da CNN estiver mal
# configurada, a Lara oferece o que ela disser. Quem vigia é
# `scripts/conferir-agenda-cnn.py`, e a regra esperada vive lá.
EXECUTOR_AGENDA = int(os.environ.get("CNN_EXECUTOR_AGENDA", "163882"))

# ⛔ A JANELA DE CONSULTA DA LARA. Decisão do Thiago em 26/10/2026:
#
#   "vamos ter que controlar a nível de Lara então, pq em outros dias a
#    secretária pode marcar exames e cirurgias... somente consultas
#    restringiremos aos horários que vc conhece."
#
# A grade da CNN fica ABERTA de propósito — é por ela que a secretária marca
# exame na quinta e cirurgia na terça. Então a grade deixou de poder ser a única
# fonte: em 26/10 ela oferecia sábado, terça e quinta, e a Lara entra no ar em
# 03/11. O `conferir-agenda-cnn.py` acusou 12 dias divergindo.
#
# ⚠️ Isto NÃO é a volta do `JANELAS` que eu apaguei em 25/10. Aquele SUBSTITUÍA
# a agenda: os candidatos saíam de `janela − ocupados`, e o buraco do meio
# (almoço, bloqueio pontual) virava oferta. Este INTERSECTA: a grade da CNN
# continua mandando, porque é ela que já subtraiu marcação, almoço e bloqueio.
# A janela só diz qual PARTE do que está livre a Lara pode oferecer.
#
# Chave = `weekday()` do Python (0 = segunda). Dia fora do dict é dia em que a
# Lara não oferece nada — e isso inclui sábado e domingo sem precisar dizer.
#
# ⚠️ A MESMA regra vive em `scripts/conferir-agenda-cnn.py`, que confere a CNN
# contra ela. Duas cópias divergiriam no dia em que a Marina mudasse um
# horário, e aí o conferidor diria "ok" para uma grade que a Lara lê diferente.
# `src/janela-de-consulta.test.ts` falha quando as duas discordam.
JANELAS_DE_CONSULTA = {
    0: [("08:00", "12:00")],   # segunda
    2: [("14:00", "18:00")],   # quarta (mudou em 24/10/2026)
    4: [("08:00", "12:00")],   # sexta
}
CONVENIO_UNIMED = 74544
CONVENIO_IASPI = 74546
CONVENIO_IPMT = 74545

# ⛔ QUAIS CONVÊNIOS ENCHEM A COTA, por PERFIL. (Thiago, 21/12/2026.)
#
# Até hoje havia uma cota só, de Unimed, contando apenas eventos com
# `idTipoConvenio == 74544`. A regra nova põe a avaliação de catarata dos TRÊS
# planos na mesma janela de 7 dias e no mesmo teto de 5/dia — e contar só Unimed
# ali seria assimetria silenciosa: a cota barraria os três e só um a encheria.
#
# Os ids vêm de `cnn.NOME_DO_CONVENIO`, lido de `/tipo-convenio/lista` em
# 24/10/2026. Não são chute.
#
# ⚠️ Por PERFIL, e não uma lista global, de propósito: o perfil `unimed` de
# rotina mantém a cota só de Unimed, que é o que ele sempre mediu. Mudar aquilo
# junto alteraria uma regra que ninguém pediu para mudar.
CONVENIOS_DA_COTA = {
    "unimed": {CONVENIO_UNIMED},
    "catarata-plano": {CONVENIO_UNIMED, CONVENIO_IASPI, CONVENIO_IPMT},
}
# Não ocupam sala de consulta: solicitação é papel, cirurgia é no hospital.
TIPOS_FORA_DA_SALA = {126596, 126578}
TIPOS_DE_EXAME = {126581, 126595}
DURACAO_DO_SLOT = 20

# ⛔ TUDO 20 MINUTOS (Thiago, 24/10/2026). Antes particular era 30 e convênio
# 20; a grade da CNN é de 20 para todos, e manter 30 aqui faria a Lara reservar
# um slot e meio — ofertas que não casam com a grade de quem marca na tela.
#
# ⚠️ A tabela continua existindo, com os cinco valores iguais, só para o dia em
# que voltarem a divergir. A justificativa anterior ("é lida nos dois sentidos,
# PERFIS e `dur_de`") ficou FALSA no mesmo diff que a escreveu: `dur_de` saiu
# junto com o eixo por nome de procedimento.
DURACOES = {"particular": 20, "unimed": 20, "retorno-cirurgia": 20,
            "retorno": 20, "exame": 20}

# perfil pedido -> (tipo, conta na cota Unimed). Pista e antecedência saem daqui.
PERFIS = {
    "particular-cirurgia": ("particular", False),
    "unimed-cirurgia":     ("unimed", False),
    "particular":          ("particular", False),
    "unimed":              ("unimed", True),
    # ⛔ AVALIAÇÃO DE CATARATA POR PLANO (Thiago, 21/12/2026). Pista de consulta,
    # sem encaixe hoje, 7 dias de antecedência e teto de 5/dia dividido entre
    # Unimed, IASPI e IPMT — ver `CONVENIOS_DA_COTA`.
    #
    # ⚠️ É DIFERENTE de `unimed-cirurgia`, que não conta cota nem espera 7 dias.
    # Aquele cobre cirurgia refrativa, pterígio e o resto; este é só catarata, e
    # catarata é o caso em que o plano precisa autorizar antes.
    "catarata-plano":      ("unimed", True),
    "retorno-cirurgia":    ("retorno-cirurgia", False),
    "retorno":             ("retorno", False),
    "exame":               ("exame", False),
}

# Encaixe no MESMO DIA: só para particular, e com 2 h de antecedência (regra do
# Thiago em 05/10/2026).
#
# São duas travas distintas e as duas são necessárias:
#
# 1. `TIPOS_COM_ENCAIXE_HOJE` — convênio exige autorização e conferência, que
#    não se resolve em horas. Para quem não é particular, hoje simplesmente não
#    existe, e o primeiro dia possível é amanhã.
# 2. `ANTECEDENCIA_MINIMA_MIN` — mesmo para particular, é o tempo de o paciente
#    ver a mensagem, decidir e chegar à clínica.
#
# Antes disso o script oferecia qualquer vaga livre do dia: às 14:00 de
# 05/10/2026 ofereceu "segunda, dia 05/10, às 10:10". O filtro de DIA existia
# (`d >= hoje`); o de HORA, não.
TIPOS_COM_ENCAIXE_HOJE = {"particular"}
ANTECEDENCIA_MINIMA_MIN = 120

# Dias extras varridos à procura de um SEGUNDO dia com vaga, depois de já ter
# achado o primeiro. Cada dia é uma requisição à agenda.
#
# ⚠️ Era 8, e isso custou tempo de resposta medido em produção no mesmo dia
# (19/10/2026): 55 s e 68 s em turnos de agenda, com um container de busca 4
# MINUTOS no ar — perto do teto de 180 s, acima do qual o paciente não recebe
# nada. O Thiago viu o buraco no grupo: "já tá 6 min sem resposta alguma".
#
# Dois é o número certo, não um chute conservador: `alvos` já só tem dias com
# janela (seg/qua/sex, ver a linha do filtro), então UM dia extra basta para
# achar o segundo dia no caso comum, e o segundo cobre o caso de o dia seguinte
# estar cheio. Não achando, a oferta sai com uma opção — que é o fallback
# combinado com o Thiago.
MAX_DIAS_EXTRA = 2

# Teto da API da CnN: `/executor-agenda/disponibilidade` recusa periodo maior
# ("deve ser de no maximo 15 dias", HTTP 400). Nao e o alcance — a CnN responde
# para qualquer data, medido ate 76 dias a frente em 23/12/2026.
JANELA_MAX_DIAS = 15
# Quantas janelas encadear quando NAO se acha nada. Quatro de 15 dias cobrem
# ~60 dias: "pode procurar pelos proximos 2 meses, sem problemas" (Thiago,
# 23/12/2026), depois de ver que o recesso de fim de ano deixava a primeira
# janela inteira vazia.
#
# ⚠️ O custo vive SO no caminho vazio: 4 janelas x 2 requisicoes = 8, contra as
# 2 de quem acha vaga na primeira. Medido em 23/12 com duas janelas: 2,4 s
# incluindo a subida do container.
#
# ⚠️ As 8 requisicoes sao TEORICAS. Tentei forcar as quatro janelas vazias em
# 23/12/2026 e nao consegui: com `--antecedencia 120` a CnN devolveu vaga em
# 23/04/2027, porque a grade da Marina e recorrente e esta publicada muito
# alem de 60 dias. Entao, na pratica, o encadeamento para na segunda janela —
# a primeira versao deste comentario especulava o contrario, e a medicao
# desmentiu.
MAX_JANELAS = 4

# ⚠️ O nome diz Unimed por história. Desde 21/12/2026 o mesmo número é o teto
# da avaliação de catarata somando Unimed, IASPI e IPMT — ver `CONVENIOS_DA_COTA`.
COTA_UNIMED_DIA = 5
ANTECEDENCIA_UNIMED = 7          # dias

RX_EXAME = re.compile(
    r"TOPOGRAFIA|MAPEAMENTO|BIOMETRIA|PAQUIMETRIA|OCT|CAMPIMETRIA|RETINOGRAFIA", re.I)
# administrativo e cirurgia: não ocupam sala de consulta
RX_IGNORAR = re.compile(
    r"SOLICITA|HONOR[ÁA]RIO|EXAMES FORA|FORA DO CONSULT|^CIRURGIA ", re.I)

RX_HORA = re.compile(r"^([01]?\d|2[0-3]):([0-5]\d)$")


def hm(s):
    """'HH:MM' -> minutos. Levanta ValueError em formato inválido (não fatia às cegas)."""
    m = RX_HORA.match((s or "").strip())
    if not m:
        raise ValueError(f"horário inválido: {s!r} (use HH:MM)")
    return int(m.group(1)) * 60 + int(m.group(2))


def mh(m):
    return f"{m // 60:02d}:{m % 60:02d}"


# ------------------------------------------------------------------- iclinic
def janela_do_dia(d):
    """[(inicio, fim)] em minutos que a Lara pode oferecer nesse dia.

    Lista vazia = a Lara não oferece nada nesse dia. Sábado, domingo, terça
    (cirurgia) e quinta caem aqui por ausência, sem precisar ser citados.
    """
    return [(hm(a), hm(b)) for a, b in JANELAS_DE_CONSULTA.get(d.weekday(), [])]


def intersecta(grade, janela):
    """Os trechos de `grade` que caem dentro de `janela`. Ambas [(ini, fim)].

    ⚠️ `janela` VAZIA devolve vazio — a Lara não oferece. Mas `grade` vazia
    também: dia sem disponibilidade na CNN é dia sem consultório, e janela não
    abre dia nenhum. As duas condições são necessárias, e é de propósito que a
    mais restritiva ganhe.
    """
    if not grade or not janela:
        return []
    out = []
    for a, b in grade:
        for ja, jb in janela:
            ini, fim = max(a, ja), min(b, jb)
            if ini < fim:
                out.append((ini, fim))
    out.sort()
    return out


class AgendaIndisponivel(RuntimeError):
    """A agenda não pôde ser lida. Melhor não responder do que responder errado."""


class Agenda:
    """Agenda e grade de horários livres, buscadas UMA vez para todo o horizonte.

    ⛔ Era uma requisição por dia, duas contando a agenda — até 22 num horizonte
    de 15 dias, com o paciente esperando no WhatsApp. Medido em 25/10/2026: os
    dois endpoints aceitam PERÍODO e devolvem a data em cada item, então o
    horizonte inteiro custa 2 requisições.
    """

    def __init__(self, de, ate):
        self.grade = cnn.disponibilidade(EXECUTOR_AGENDA, de, ate)
        self.por_data = {}
        for e in cnn.agenda(de, ate):
            self.por_data.setdefault(e.get("data"), []).append(e)

    def eventos(self, d):
        return self.por_data.get(d.isoformat(), [])

    def livres(self, d):
        """[(inicio, fim)] em minutos — o que a CNN diz que pode ser oferecido.

        ⛔ A GRADE, não a janela. Antes eu reduzia isto a `(min, max)` e
        derivava os candidatos de `janela − ocupados`. Hoje passa por acidente,
        porque as janelas da Marina são contíguas (seg 08–12, qua 14–18, sex
        08–12). No dia em que a clínica configurar manhã E tarde — a forma que
        o próprio mapeamento mediu em 21/10 — o intervalo do almoço entrava na
        janela e a Lara ofereceria 12:40, em cima de bloqueio.

        ⚠️ A grade da CNN subtrai TODA marcação, exame inclusive. Para consulta
        isso sub-oferece: um slot tomado só por exame deixa de aparecer, embora
        a clínica permita choque entre exame e consulta. É o erro BARATO
        (deixar de oferecer) no lugar do caro (oferecer em cima de bloqueio), e
        fica assim de propósito até haver medição de quanto custa.

        ⛔ E INTERSECTADA com `JANELAS_DE_CONSULTA`. A grade responde "o que
        está livre"; a janela responde "o que a Lara pode oferecer". As duas
        perguntas deixaram de ter a mesma resposta em 26/10/2026, quando ficou
        decidido manter a agenda aberta para a secretária marcar exame e
        cirurgia nos outros dias.
        """
        da_cnn = [(hm(a), hm(b)) for a, b in self.grade.get(d.isoformat(), [])]
        return intersecta(da_cnn, janela_do_dia(d))


def ocupacao(eventos):
    """(ocupados_consulta, ocupados_exame, por_convenio) dos eventos da CNN.

    ⚠️ O terceiro item era `n_unimed`, um inteiro. Virou contagem POR convênio em
    21/12/2026, porque a cota deixou de ser de um plano só: a avaliação de
    catarata divide um teto entre Unimed, IASPI e IPMT. Quem pergunta "quantos
    enchem a cota?" agora soma os ids do seu perfil — ver `CONVENIOS_DA_COTA`.

    ⚠️ `travado` saiu da tupla. No iClinic o bloqueio era um STATUS (`bl`/`hd`)
    que vinha junto dos eventos; na CNN bloqueio é AUSÊNCIA de disponibilidade,
    e quem responde isso é `Agenda.janela`. Deixar um `travado` aqui que nunca
    fosse verdadeiro seria pior que não ter: daria a impressão de que o dia
    bloqueado está sendo checado.
    """
    cons, exam, por_convenio = [], [], {}
    for e in eventos:
        if e.get("status") in cnn.STATUS_SEM_VALOR:
            continue                      # cancelado/faltou: o horário está vago
        hora = (e.get("horaInicio") or "")[:5]
        if not hora:
            continue
        tipo = e.get("idTipoConsulta")
        if tipo in TIPOS_FORA_DA_SALA:
            continue                      # solicitação e cirurgia não ocupam sala
        ini = hm(hora)
        fim_ev = (e.get("horaFim") or "")[:5]
        # A duração REAL do evento, quando a CNN a informa. O `dur_de` por nome
        # era aproximação; aqui o dado existe e é melhor.
        dur = (hm(fim_ev) - ini) if fim_ev and hm(fim_ev) > ini else DURACAO_DO_SLOT
        par = (ini, ini + dur)
        if tipo in TIPOS_DE_EXAME:
            exam.append(par)
        else:
            cons.append(par)
            idc = e.get("idTipoConvenio")
            if idc is not None:
                por_convenio[idc] = por_convenio.get(idc, 0) + 1
    return sorted(cons), sorted(exam), por_convenio


# ------------------------------------------------------------------ vagas
def buraco_com(ocupados, inicio, dur):
    """Minutos ociosos ENTRE agendamentos se marcarmos aqui. É o que queremos minimizar."""
    xs = sorted(ocupados + [(inicio, inicio + dur)])
    return sum(max(0, b[0] - a[1]) for a, b in zip(xs, xs[1:]))


def choca(ocupados, inicio, dur):
    """Sobreposição clássica de intervalos."""
    return any(a < inicio + dur and inicio < b for a, b in ocupados)


def vaga(d, inicio, dur, ocup, n_unimed, pedido=False):
    return {"data": d.isoformat(), "dia_semana": DIAS_PT[d.weekday()],
            "inicio": mh(inicio), "fim": mh(inicio + dur),
            "buraco_resultante": buraco_com(ocup, inicio, dur),
            "agenda_vazia": not ocup, "unimed_no_dia": n_unimed,
            "pedido_pelo_paciente": pedido}


def vagas_do_dia(eventos, d, pista, dur, hora, livres, minimo_hm=None):
    """(vagas, recusa) para um dia. Pura — não toca a rede, dá para testar sozinha.

    `livres` é a GRADE da CNN: [(inicio, fim)] em minutos, já sem bloqueio,
    almoço e marcações. Os candidatos saem DELA, e não de uma janela menos a
    ocupação — era assim que o buraco do meio do dia sumia.

    `minimo_hm` é o começo mais cedo aceitável, em minutos desde a meia-noite.
    Serve para HOJE: sem ele o script oferece horário que já passou, porque o
    filtro de dia (`d >= hoje`) não diz nada sobre a hora.
    """
    if not livres:
        return [], "não há consultório neste dia"

    cabem = [(a, b) for a, b in livres if b - a >= dur]
    if minimo_hm is not None:
        cabem = [(a, b) for a, b in cabem if a >= minimo_hm]
        if not cabem:
            return [], "já passou da hora de encaixar hoje"

    cons, exam, por_convenio = ocupacao(eventos)
    # Campo de diagnóstico: continua sendo a contagem de UNIMED, que é o que
    # o nome `unimed_no_dia` diz. A cota, que agora pode somar três planos, é
    # checada antes disto, em `main`.
    n_unimed = por_convenio.get(CONVENIO_UNIMED, 0)
    # A ocupação continua servindo ao RANKING (o "buraco" que a vaga deixa) e à
    # cota Unimed. Ela não decide mais o que está livre — quem decide é a CNN.
    ocup = exam if pista == "exame" else cons

    if hora:
        ini = hm(hora)
        if not any(a == ini for a, _ in cabem):
            return [], "horário ocupado ou fora da grade"
        return [vaga(d, ini, dur, ocup, n_unimed, pedido=True)], None

    return [vaga(d, a, dur, ocup, n_unimed) for a, _ in cabem], None


# ------------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--perfil", required=True, choices=sorted(PERFIS))
    ap.add_argument("--dia", help="checar uma data específica (YYYY-MM-DD)")
    ap.add_argument("--hora", help="checar um horário específico (HH:MM); exige --dia")
    ap.add_argument("--dias", type=int, default=14, help="horizonte de busca")
    ap.add_argument("--antecedencia", type=int, default=0,
                    help="dias mínimos a partir de hoje; soma-se à regra do perfil")
    ap.add_argument("--todas", action="store_true",
                    help="listar todas as vagas do dia; exige --dia")
    a = ap.parse_args()

    def responder(linhas, vagas=(), recusas=()):
        for l in linhas:
            print(l)
        print(json.dumps({"wakeAgent": False, "perfil": a.perfil,
                          "vagas": list(vagas), "recusas": list(recusas)},
                         ensure_ascii=False))

    if a.hora and not a.dia:
        print("--hora exige --dia.", file=sys.stderr)
        responder([]); return 1
    if a.todas and not a.dia:
        print("--todas exige --dia.", file=sys.stderr)
        responder([]); return 1
    try:
        dia_pedido = date.fromisoformat(a.dia) if a.dia else None
        if a.hora:
            hm(a.hora)                      # valida cedo, antes de qualquer trabalho
    except ValueError as exc:
        print(f"entrada inválida: {exc}", file=sys.stderr)
        responder([], recusas=[(a.dia or "-", f"entrada inválida: {exc}")])
        return 1

    tipo, conta_cota = PERFIS[a.perfil]
    dur = DURACOES[tipo]
    pista = "exame" if tipo == "exame" else "consulta"
    # A antecedência do PERFIL (cota Unimed) e a do PREPARO (--antecedencia) são
    # independentes e as duas valem: quem é Unimed e usa lente de contato espera
    # o maior dos dois prazos, não a soma nem o menor.
    #
    # `--antecedencia` entrou em 19/10/2026 para o preparo de lente de contato:
    # a lente deforma a córnea e a medida da avaliação refrativa sai errada, e
    # sem isto a Lara podia oferecer amanhã para quem precisa de 3 dias sem usar
    # — o paciente viaja, faz o exame, e o exame não presta.
    antec = max(ANTECEDENCIA_UNIMED if conta_cota else 0, max(0, a.antecedencia))
    hoje = datetime.now(TZ).date()
    minimo = hoje + timedelta(days=antec)

    # Hoje só entra para quem pode encaixar no mesmo dia. Para os demais o
    # primeiro dia possível é amanhã, e dizer isso aqui evita calcular vagas que
    # seriam descartadas depois.
    primeiro = max(
        hoje if tipo in TIPOS_COM_ENCAIXE_HOJE else hoje + timedelta(days=1),
        minimo,
    )

    # ⚠️ O filtro por dia-da-semana saiu com o JANELAS. Quem diz se há
    # consultório é a CNN, por dia — inclusive feriado e bloqueio pontual, que
    # uma tabela de dias da semana nunca soube.
    #
    # ⛔ JANELAS ENCADEADAS, 23/12/2026. Antes era UMA lista de `--dias + 1`
    # datas, e a busca morria no fim dela: janela inteira vazia virava "nenhuma
    # vaga encontrada no período", sem olhar o dia seguinte ao horizonte.
    #
    # Isso é mentira num recesso. Em 23/12/2026 a agenda da Marina estava
    # fechada de 24/12 a 30/12 e reabria em 04/01 — e a CnN responde para
    # QUALQUER data: medido 20, 48 e 76 dias à frente, tudo normal. O teto de 15
    # dias é o tamanho da JANELA por requisição, não o alcance.
    #
    # ⚠️ Só encadeia quando vem vazio, e o custo é baixo porque `Agenda` busca o
    # horizonte inteiro em 2 requisições (ver o docstring dela) — não é uma por
    # dia, apesar do que diz o comentário do `MAX_DIAS_EXTRA` logo abaixo, que
    # é anterior ao lote de 25/10/2026. Então o pior caso são 6 requisições,
    # e só no caminho em que hoje a resposta é "não tem" — que é a pior
    # resposta para se dar errado.
    if dia_pedido:
        janelas = [[dia_pedido]] if dia_pedido >= primeiro else []
    else:
        janelas, base = [], primeiro
        # A primeira respeita `--dias`; as de reforço usam o teto da API.
        largura = min(a.dias + 1, JANELA_MAX_DIAS)
        for _ in range(MAX_JANELAS):
            janelas.append([base + timedelta(days=i) for i in range(largura)])
            base += timedelta(days=largura)
            largura = JANELA_MAX_DIAS
    alvos = janelas[0] if janelas else []

    if dia_pedido == hoje and tipo not in TIPOS_COM_ENCAIXE_HOJE:
        responder([f"{hoje.isoformat()}: encaixe no mesmo dia só para particular."],
                  vagas=[], recusas=[(hoje.isoformat(), "mesmo dia só para particular")])
        return 0

    cab = [f"perfil: {a.perfil} ({dur} min, pista {pista})"]
    if conta_cota:
        cab.append(f"regra Unimed: mínimo {antec} dias de antecedência, teto {COTA_UNIMED_DIA}/dia")

    # ⛔ A pré-checagem sem rede ACABOU, e de propósito.
    #
    # Ela existia porque subir o Chromium e fazer login custava 6–9 s, e
    # "terça tem consulta?" é pergunta esperada. Sem navegador, perguntar à CNN
    # é um GET de ~200 ms — e a resposta dela sabe de feriado e bloqueio
    # pontual, que a tabela local nunca soube. A otimização cobrava uma segunda
    # fonte da verdade e não compra mais nada.
    if not alvos:
        responder(cab + ["", "Esse dia já passou."])
        return 0

    achadas, recusas, falhou_leitura = [], [], False
    # ⛔ Sem navegador. O bloco que vinha aqui subia o Chromium, esperava o
    # campo de e-mail habilitar (45 s de orçamento), fazia login e pegava o
    # csrftoken — ~60 linhas de comentário sobre /dev/shm, tracker com DNS
    # quebrado e corrida perdida. Nada disso existe contra a API da CNN.
    for alvos in janelas:
        try:
            agenda = Agenda(alvos[0].isoformat(), alvos[-1].isoformat())
        except cnn.CnnIndisponivel as exc:
            responder(cab + ["", f"Não consegui ler a agenda: {exc}"],
                      vagas=[], recusas=[("horizonte", str(exc))])
            return 1

        extras = 0
        for d in alvos:
            ds = d.isoformat()
            # cota e antecedência não dependem da agenda do dia: barre antes de buscar
            # Vale para TODO perfil agora, não só para quem conta cota: o
            # preparo de lente não tem nada a ver com convênio.
            if d < minimo:
                recusas.append((ds, f"antecedência mínima de {antec} dias"))
                continue
            agora = datetime.now(TZ)
            minimo_hm = (agora.hour * 60 + agora.minute + ANTECEDENCIA_MINIMA_MIN
                         if d == agora.date() else None)
            try:
                livres = agenda.livres(d)
                ev = agenda.eventos(d)
            except AgendaIndisponivel as exc:
                recusas.append((ds, f"não consegui ler a agenda — {exc}"))
                falhou_leitura = True
                continue
            if conta_cota:
                _, _, por_conv = ocupacao(ev)
                # Os convênios que enchem a cota DESTE perfil. O fallback é Unimed
                # só — se alguém criar um perfil com cota e esquecer de declarar
                # quais planos a enchem, o comportamento é o antigo, não "sem cota".
                ids_cota = CONVENIOS_DA_COTA.get(a.perfil, {CONVENIO_UNIMED})
                n_cota = sum(por_conv.get(i, 0) for i in ids_cota)
                if n_cota >= COTA_UNIMED_DIA:
                    # ⚠️ DERIVADO de `cnn.NOME_DO_CONVENIO`, não escrito à mão. Era um
                    # ternário com "Unimed/IASPI/IPMT" chapado: acrescentar um 4º
                    # plano em `CONVENIOS_DA_COTA` fazia esta mensagem MENTIR sobre
                    # quais planos encheram a cota — e ela é a única linha que um
                    # humano lê quando um dia é recusado.
                    quais = "/".join(
                        sorted(cnn.NOME_DO_CONVENIO.get(i, str(i)) for i in ids_cota))
                    recusas.append((ds, f"cota {quais} cheia ({n_cota}/{COTA_UNIMED_DIA})"))
                    continue
            vs, motivo = vagas_do_dia(ev, d, pista, dur, a.hora, livres, minimo_hm)
            if motivo:
                recusas.append((f"{ds} {a.hora}", motivo))
            achadas.extend(vs)
            # Para no SEGUNDO dia com vaga, não no primeiro.
            #
            # Antes era `if achadas: break`, com a razão escrita "compactação
            # é intradia: o dia mais cedo já resolve". Verdade para UMA vaga
            # — e foi o que inviabilizou a decisão do Thiago de 19/10/2026,
            # de oferecer duas opções em dias DISTINTOS: `achadas` nunca
            # tinha mais de um dia, então o host caía sempre no fallback do
            # mesmo dia e o paciente recebia "17:40 ou 18:00".
            #
            # A compactação continua intradia e o `sort` abaixo continua
            # pondo o dia mais cedo primeiro: o segundo dia é alternativa,
            # nunca preferência.
            #
            # ⚠️ TETO de dias extras, e ele é sobre TEMPO DE RESPOSTA, não
            # só sobre o limite de 180 s: cada dia extra é uma requisição, e
            # com 8 a resposta chegou a 68 s em produção. Ver MAX_DIAS_EXTRA.
            if not a.todas:
                dias_com_vaga = {v["data"] for v in achadas}
                if len(dias_com_vaga) >= 2:
                    break
                if achadas:
                    extras += 1
                    if extras >= MAX_DIAS_EXTRA:
                        break

            # Data primeiro: "próximo slot disponível" quer dizer o mais cedo. A compactação
            # desempata DENTRO do dia — é por isso que o break acima, no dia mais cedo que
            # tem vaga, não descarta nada melhor.

        # Achou nesta janela: a proxima so existe para o caso vazio.
        if achadas:
            break
    achadas.sort(key=lambda v: (v["data"], v["buraco_resultante"], v["inicio"]))
    # Até 3 por dia, dos 2 primeiros dias — e não as 3 melhores no geral.
    #
    # Com `achadas[:3]` e um dia com 3 vagas ou mais, o segundo dia NUNCA chegava
    # ao JSON, e o `duasOpcoes` do host não tinha como oferecer dias distintos.
    if a.todas or a.dia:
        top = achadas
    else:
        top, por_dia = [], {}
        for v in achadas:                      # já ordenado por (data, encaixe)
            n = por_dia.get(v["data"], 0)
            if len(por_dia) >= 2 and v["data"] not in por_dia:
                break
            if n >= 3:
                continue
            por_dia[v["data"]] = n + 1
            top.append(v)

    if top:
        linhas = [""]
        for v in top:
            extra = (" (agenda vazia — este paciente ancora o dia)" if v["agenda_vazia"]
                     else f" (deixa {v['buraco_resultante']} min de buraco no dia)")
            linhas.append(f"   {v['dia_semana']} {v['data']}  {v['inicio']}–{v['fim']}{extra}")
    else:
        linhas = ["", f"{a.hora} de {a.dia} não dá." if a.hora
                      else ("Não consegui ler a agenda — NÃO ofereça horário, escale."
                            if falhou_leitura else "Nenhuma vaga encontrada no período.")]
        linhas += [f"   {ds}: {m}" for ds, m in recusas[:6]]
        if a.hora:
            linhas.append("   → rode sem --hora para ver o que há nesse dia.")

    responder(cab + linhas, top, recusas[:10])
    return 0


if __name__ == "__main__":
    sys.exit(main())
