#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""O laço de espera do runner aprova pendente TARDIO e ignora a cobrança?

## Por que isto existe

Em 22/12/2026 um lote de 12 cenários devolveu 14 falhas duras, e **nenhuma era
da Lara**. O harness tinha duas esperas em série com tetos diferentes:

    aprovados = espera_e_aprova(marco)   # desistia em  60 s
    partes    = espera_resposta(marco)   # esperava    240 s

O turno real custa 70 a 170 s, então o pendente quase sempre nascia depois dos
60 s: a primeira espera desistia, ninguém aprovava, e a segunda queimava 240 s
esperando um texto que a desistência tinha impedido de sair. 60 + 240 = 300 s, a
cadência exata que o grupo registrou naquela noite.

E, de quebra, o que a segunda espera devolvia era a COBRANÇA do host
("⏰ *X4M6* esperando aprovação há 3 min") como se fosse a Lara falando — isto
é, a prova de que a resposta não saiu era contabilizada como a resposta.

Este checador simula o caso difícil com relógio e banco falsos, em
milissegundos e sem token: container lento (90 s), cobrança no meio (30 s), e
exige que o laço aprove, ignore o nag e devolva o texto dentro do teto.
"""
import sys, importlib.util, types
sys.argv = ['x', '--listar']
spec = importlib.util.spec_from_file_location('tl', 'scripts/testar-lara.py')
tl = importlib.util.module_from_spec(spec); spec.loader.exec_module(tl)

RELOGIO = {'t': 0.0}
tl.time = types.SimpleNamespace(
    time=lambda: RELOGIO['t'],
    sleep=lambda s: RELOGIO.__setitem__('t', RELOGIO['t'] + s),
)
tl.PASSO, tl.QUIETUDE, tl.TIMEOUT_TURNO = 2, 10, 240

BANCO = []          # o que o "chat" tem
FILA = [{'codigo': 'X4M6', 'quando': 10 ** 13}]   # pendente, nunca aprovado
APROVADOS = []

def aprova_falso(desde):
    # só libera a resposta depois dos 90 s, como o container real
    if RELOGIO['t'] < 90 or not FILA:
        return []
    cod = FILA.pop()['codigo']
    APROVADOS.append(cod)
    BANCO.append('As consultas de rotina são particulares, no valor de R$ 430,00.')
    return [cod]

tl.aprova_pendentes = aprova_falso

class FakeConn:
    def __enter__(self): return self
    def __exit__(self, *a): return False
    def execute(self, sql, params):
        # a cobrança entra aos 30 s e NÃO pode contar como resposta
        if RELOGIO['t'] >= 30 and not any('esperando' in x for x in BANCO):
            BANCO.insert(0, '⏰ *X4M6* esperando aprovação há 3 min')
        return types.SimpleNamespace(
            fetchall=lambda: [{'content': c} for c in BANCO])
tl.conn = lambda: FakeConn()

partes, aprovados = tl.espera_resposta('2026-12-22T21:00:00.000Z')
print('t final        : %.0f s   (teto 240)' % RELOGIO['t'])
print('aprovações     : %r' % (aprovados,))
print('partes         : %r' % (partes,))
assert aprovados == ['X4M6'], 'nao aprovou o pendente tardio'
assert len(partes) == 1, 'devolveu %d partes, esperava 1' % len(partes)
assert 'esperando aprovação' not in partes[0], 'devolveu a COBRANCA como resposta'
assert '430' in partes[0], 'nao devolveu o texto real'
assert RELOGIO['t'] < 240, 'estourou o teto'
print('\nOK: aprovou aos ~90s, ignorou a cobrança, devolveu o texto dentro do teto.')
