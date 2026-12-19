import fs from 'fs';
import path from 'path';

import { describe, expect, it } from 'vitest';

/**
 * ⛔ A orientação PÓS-operatória é conteúdo médico e é da Dra. Marina. Este
 * teste não julga o texto — cobra o que, mudando em silêncio, faria o
 * paciente errado receber a mensagem errada.
 */
const PASTA = path.join(
  process.cwd(),
  'groups/whatsapp_atendimento-dra-marina/scripts',
);
const TEXTOS = fs.readFileSync(path.join(PASTA, 'textos_pos_op.py'), 'utf-8');
const SCRIPT = fs.readFileSync(path.join(PASTA, 'cirurgia_pos_op.py'), 'utf-8');
const corpo = (f: string) =>
  f
    .split('\n')
    .filter((l) => !l.trim().startsWith('#'))
    .join('\n');
// ⚠️ Fatia só o mapa, e ancora em `\nPOR_CIRURGIA` com a quebra de linha.
// Duas armadilhas já me pegaram aqui: ir até `def texto(` engolia o
// `ATRASO_POR_CIRURGIA`, e âncora sem quebra de linha casa DENTRO de
// `ATRASO_POR_CIRURGIA = {`, que contém `POR_CIRURGIA = {` como substring e
// aparece antes no arquivo. O teste passava a ler os prazos (0, 0, 3) como
// se fossem nomes de texto.
const INI_MAPA = TEXTOS.indexOf('\nPOR_CIRURGIA = {') + 1;
const MAPA = TEXTOS.slice(INI_MAPA, TEXTOS.indexOf('}', INI_MAPA));

describe('texto pós-operatório', () => {
  // ⛔ PRK continua sem texto: dói nos primeiros dias e cicatriza epitélio —
  // nem o da catarata nem o do LASIK servem. 4 das 12 cirurgias do último ano.
  // ✅ Os três têm texto desde 19/12/2026. Antes o PRK não tinha e este
  // teste cobrava a ausência; agora cobra que cada um tenha o SEU.
  it('as três cirurgias têm texto próprio', () => {
    for (const c of ['CIRURGIA CATARATA', 'CIRURGIA LASIK', 'CIRURGIA PRK']) {
      expect(MAPA, c).toContain(c);
    }
  });

  // ⛔ O prazo e o texto andam juntos: "nesta noite" chegando no terceiro
  // dia, ou "já se passaram alguns dias" na primeira noite, é a mesma
  // mentira. Toda cirurgia com texto precisa de prazo declarado.
  it('toda cirurgia com texto tem prazo declarado', () => {
    const prazos = TEXTOS.slice(
      TEXTOS.indexOf('ATRASO_POR_CIRURGIA = {'),
      TEXTOS.indexOf('}', TEXTOS.indexOf('ATRASO_POR_CIRURGIA = {')),
    );
    for (const c of ['CIRURGIA CATARATA', 'CIRURGIA LASIK', 'CIRURGIA PRK']) {
      expect(prazos, `${c} sem prazo`).toContain(c);
    }
    // O PRK é o único que NÃO sai no dia: a visão piora do 3º ao 5º.
    expect(prazos).toMatch(/"CIRURGIA PRK":\s*3/);
  });

  // ⛔ O desenho é um texto POR CIRURGIA (Thiago, 11/12/2026). Dois
  // procedimentos apontando para a mesma constante seria reusar texto entre
  // recuperações diferentes — o erro que o mapa existe para impedir.
  it('nenhum texto é reusado entre duas cirurgias', () => {
    const alvos = [...MAPA.matchAll(/"CIRURGIA [^"]+":\s*(\w+)/g)].map(
      (m) => m[1],
    );
    expect(alvos.length).toBeGreaterThanOrEqual(2);
    expect(new Set(alvos).size, `textos reusados: ${alvos}`).toBe(alvos.length);
  });

  // ⛔ O repositório é PÚBLICO e o telefone da médica já vazou uma vez.
  it('o telefone vem do ambiente, nunca do arquivo', () => {
    expect(TEXTOS).toContain('TELEFONE_MEDICA');
    expect(TEXTOS).not.toMatch(/\b9?\d{4}[-\s]?\d{4}\b/);
  });

  // ⚠️ O paciente não pode ler o mesmo número duas vezes: um texto traz o
  // telefone no corpo, o outro recebe o rodapé. Nunca os dois.
  it('o telefone não aparece duplicado em nenhum texto', () => {
    expect(corpo(TEXTOS)).toContain('"{telefone_medica}" in t');
  });
});

describe('guardas do envio pós-operatório', () => {
  // ⛔ AGENDADO é cirurgia que não aconteceu; CANCELADO é a que não vai
  // acontecer. Pós-operatório para qualquer um dos dois assusta o paciente.
  it('só FINALIZADO dispara', () => {
    expect(corpo(SCRIPT)).toContain('STATUS_VALIDOS = {cnn.STATUS_COMPARECEU}');
  });

  // ⛔ Marcador antes de agendar: errar deixando de mandar é melhor que mandar
  // orientação pós-cirúrgica em dobro.
  it('o marcador é gravado antes de agendar a task', () => {
    expect(corpo(SCRIPT)).toContain(
      'grava_estado(estado)\n        escreve_task',
    );
  });

  // ⛔ ESCALONAMENTO (Thiago, 11/12/2026): nada de disparo em massa no mesmo
  // segundo, que é o que faz a Meta bloquear o número. O script AGENDA uma
  // task por paciente com intervalo entre elas — e não resolve com `sleep`,
  // porque o pré-check do agent-runner mata o container em 180 s.
  it('as mensagens são escalonadas, não enviadas em rajada', () => {
    const c = corpo(SCRIPT);
    expect(c).toContain('INTERVALO_MIN, INTERVALO_MAX');
    expect(c).toMatch(/random\.randint\(\s*INTERVALO_MIN,\s*INTERVALO_MAX\)/);
    expect(c).toContain('"schedule_type": "once"');
    // ⚠️ O coletor escreve mensagem SIM — para o GRUPO, em `avisa_grupo`, e
    // desde 12/12/2026 com `chatJid`, porque sem ele o IPC apaga o arquivo em
    // silêncio. Então "não tem chatJid" deixou de ser prova de nada: a
    // propriedade real é o DESTINO. Grupo termina em `@g.us`; paciente, em
    // `@s.whatsapp.net`. A versão anterior deste teste usava o atalho errado
    // e quebrou quando o aviso ao grupo ganhou destino.
    expect(c).not.toContain('@s.whatsapp.net');
    expect(c).toContain('CHAT_JID');
    expect(c).toContain('send_pos_op.py');
    // E o sleep não é o mecanismo.
    expect(c).not.toMatch(/time\.sleep\((?!0\.05)/);
  });

  it('modo seco é o padrão', () => {
    const c = corpo(SCRIPT);
    expect(c).toContain('enviar = "--enviar" in sys.argv');
    expect(c).toContain('if not enviar:');
  });

  // A mensagem sai de noite: orientação cirúrgica às 3h da manhã assusta.
  it('a janela de envio é noturna', () => {
    const m = corpo(SCRIPT).match(/HORA_MIN, HORA_MAX = (\d+), (\d+)/);
    expect(m, 'faltou a janela de horário').not.toBeNull();
    expect(Number(m![1])).toBeGreaterThanOrEqual(17);
    expect(Number(m![2])).toBeLessThanOrEqual(23);
  });

  it('cirurgia sem texto nunca vira envio', () => {
    const c = corpo(SCRIPT);
    const i = c.indexOf('sem_texto.append(item)');
    expect(i).toBeGreaterThan(-1);
    expect(c.slice(i, i + 80)).toContain('continue');
  });

  it('a origem está na allowlist e bate com o script', () => {
    const ipc = fs.readFileSync(
      path.join(process.cwd(), 'src/ipc.ts'),
      'utf-8',
    );
    expect(
      ipc.slice(
        ipc.indexOf('DM_ALLOWED_ORIGINS'),
        ipc.indexOf('export function patientDmBlocked'),
      ),
    ).toContain("'send_pos_op'");
    expect(SCRIPT).toContain('ORIGIN = "send_pos_op"');
  });
});
