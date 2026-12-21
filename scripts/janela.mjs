/**
 * "A Lara atende agora?" — a MESMA resposta que o host usa, impressa em JSON.
 *
 * ⛔ POR QUE É UM ARQUIVO, e não um `node -e` dentro do Python.
 *
 * O pré-check de `testar-lara.py` tinha uma cópia da aritmética de horário em
 * Python, que divergiu e inverteu (liberava a passada quando a Lara estava muda
 * e a recusava quando ela atendia). O conserto foi perguntar ao host — mas a
 * primeira versão embutia este programa como string literal no Python, e aí:
 *
 *   - `e.janelaDaLara ? e.janelaDaLara() : null` fazia um rename em
 *     `expediente.ts` virar `janela: null`, e o pré-check barrava com "janela
 *     não informada" — diagnóstico enganoso, que é o modo de falha que ele
 *     existe para evitar, uma camada mais embaixo;
 *   - o programa era invisível para o tsc, o eslint, o grep-por-chamadores e a
 *     suíte. Nada provava que o contrato continuava de pé.
 *
 * Como arquivo, o import é nomeado: se `janelaDaLara` for renomeada, isto
 * EXPLODE em vez de mentir.
 *
 * ⚠️ Lê o `dist/`, não o fonte. Build velho numa máquina de desenvolvimento é
 * uma terceira fonte de verdade, mais silenciosa — rode `npm run build` antes de
 * confiar na resposta.
 *
 * Uso: `node scripts/janela.mjs` a partir da raiz do repo.
 */
import { horaLocal, janelaDaLara, textoDaJanelaDaLara } from '../dist/expediente.js';

console.log(
  JSON.stringify({
    janela: janelaDaLara(),
    texto: textoDaJanelaDaLara(),
    hora: horaLocal(),
  }),
);
