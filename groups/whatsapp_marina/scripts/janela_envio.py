"""Quando é aceitável uma mensagem nossa chegar no celular de um paciente.

⛔ POR QUE ISTO EXISTE. A tabela de feriados morava dentro do
`send_retornos_batch.py`, e o `send_avaliacoes_batch.py` não tinha nenhuma:
ele agendava a partir de `now`, sempre. Enquanto a lista de avaliação expirava
em 2h isso quase não aparecia — a Marina respondia no meio da tarde ou não
respondia. Com a lista passando a valer até o dia seguinte (04/12/2026), um
"1,3" às 23h ou às 6h da manhã viraria mensagem a paciente naquela hora.

Duas cópias da mesma tabela de feriados na MESMA pasta é o caso em que
duplicar não se justifica: aqui existe mount comum, logo existe módulo comum.
(Diferente do `cnn.py` e do `clinica.py`, que são copiados entre pastas de
grupo porque o container monta só `/workspace/group` — ver o docstring deles.)
"""

import random
from datetime import date, datetime, timedelta, timezone

TZ_OFFSET = timezone(timedelta(hours=-3))  # America/Fortaleza

# Hora civil para falar com paciente. Fora disso, espera.
HORA_ABRE = 8
HORA_FECHA = 20
# Quando empurra para outro dia, começa por aqui (+ jitter).
HORA_DE_RETOMADA = 9

# Feriados nacionais brasileiros — fixos + móveis (2026–2027)
FERIADOS = {
    # 2026 — Páscoa: 5/abr
    date(2026, 1, 1),
    date(2026, 2, 16),   # Carnaval Segunda
    date(2026, 2, 17),   # Carnaval Terça
    date(2026, 4, 3),    # Sexta-Feira Santa
    date(2026, 4, 21),   # Tiradentes
    date(2026, 5, 1),    # Dia do Trabalho
    date(2026, 6, 4),    # Corpus Christi
    date(2026, 9, 7),    # Independência
    date(2026, 10, 12),  # Nossa Sra. Aparecida
    date(2026, 11, 2),   # Finados
    date(2026, 11, 15),  # Proclamação da República
    date(2026, 11, 20),  # Consciência Negra
    date(2026, 12, 25),  # Natal
    # RECESSO 24/12/2026 a 03/01/2027 (clinica fechada, nao e feriado).
    date(2026, 12, 24),
    date(2026, 12, 26),
    date(2026, 12, 27),
    date(2026, 12, 28),
    date(2026, 12, 29),
    date(2026, 12, 30),
    date(2026, 12, 31),
    date(2027, 1, 2),
    date(2027, 1, 3),
    # 2027 — Páscoa: 28/mar
    date(2027, 1, 1),
    date(2027, 2, 8),
    date(2027, 2, 9),
    date(2027, 3, 26),
    date(2027, 4, 21),
    date(2027, 5, 1),
    date(2027, 5, 27),   # Corpus Christi
    date(2027, 9, 7),
    date(2027, 10, 12),
    date(2027, 11, 2),
    date(2027, 11, 15),
    date(2027, 11, 20),
    date(2027, 12, 25),  # Natal
    # LOCAIS de 2027, acrescentados em 23/12/2026 a pedido do Thiago. 2026 fica
    # só com os nacionais: as datas locais daquele ano já tinham passado.
    # A cópia canônica é `src/feriados.ts`; `feriados-copias.test.ts` policia.
    date(2027, 8, 16),   # Aniversário de Teresina    — municipal
    date(2027, 10, 19),  # Dia do Piauí               — estadual
    date(2027, 12, 8),   # N. Sra. da Conceição       — municipal
}


def is_business_day(d: date) -> bool:
    return d.weekday() < 5 and d not in FERIADOS


def proximo_dia_util(d: date) -> date:
    d += timedelta(days=1)
    while not is_business_day(d):
        d += timedelta(days=1)
    return d


def horario_civil_de_envio(now_local: datetime) -> datetime:
    """Agora, se dá para falar com paciente agora; senão o próximo momento em que dá.

    ⚠️ O jitter não é enfeite. Sem ele, tudo que foi empurrado para o mesmo dia
    sai às 9h00m00s em fila — e duas filas diferentes (uma lista de sábado e
    uma de domingo, por exemplo) começam no mesmo segundo. Isso é a cara de
    disparo em massa, que é o que o escalonamento existe para não parecer.
    """
    if is_business_day(now_local.date()) and HORA_ABRE <= now_local.hour < HORA_FECHA:
        return now_local
    d = now_local.date()
    # Antes de abrir num dia útil: espera só até abrir, no mesmo dia.
    if is_business_day(d) and now_local.hour < HORA_ABRE:
        base = datetime(d.year, d.month, d.day, HORA_ABRE, 0, 0,
                        tzinfo=now_local.tzinfo)
    else:
        d = proximo_dia_util(d)
        base = datetime(d.year, d.month, d.day, HORA_DE_RETOMADA, 0, 0,
                        tzinfo=now_local.tzinfo)
    return base + timedelta(seconds=random.randint(0, 1800))
