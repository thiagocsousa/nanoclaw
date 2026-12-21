/**
 * Mensagem que chegou e nunca descriptografou — o terceiro sumidouro silencioso.
 *
 * O `messages.upsert` entrega eventos com `message: null` quando a sessão
 * Signal não abre o envelope (`SessionError`). Os quatro caminhos de entrada
 * tratam isso com `if (!msg.message) continue;`, sem log: a mensagem chegou,
 * foi descartada, e ninguém soube — o mesmo formato de falha da DM endereçada
 * por LID, que levou duas semanas para ser notada.
 *
 * ⚠️ Medido no espelho cru em 07/11/2026, 10h36 de log, instância do
 * atendimento + principal: **604 ids falharam, 262 se recuperaram na
 * retentativa e 342 nunca tiveram versão legível**, contra 1072 ids legíveis.
 * Ou seja: ~24% da entrada se perdia, e avisar na PRIMEIRA falha erraria em
 * 43% dos casos — porque o baileys repete o mesmo id 8 a 12 vezes e boa parte
 * das repetições abre.
 *
 * Daí a forma: registra a falha, espera a janela de graça, e só avisa o que
 * nunca chegou legível. O que se recupera sai da lista em silêncio.
 *
 * Segue a disciplina de `janela-de-ids.ts` (teto + descarte do mais antigo) e
 * existe como módulo próprio pela mesma razão: decisão enterrada em método
 * privado de classe que fala com socket não tem como ser medida.
 */

export interface MensagemPerdida {
  id: string;
  jid: string;
  esperaMs: number;
}

/** Quanto do passado recente o placar enxerga. */
export const JANELA_DO_PLACAR_MS = 30 * 60_000;

/** Intervalo mínimo entre dois avisos de sessão quebrada. */
export const ENTRE_AVISOS_DE_SESSAO_MS = 60 * 60_000;

/**
 * Quantas perdas já bastam para afirmar que a sessão quebrou.
 *
 * ⚠️ Não é 1. O baileys repete o mesmo id 8 a 12 vezes e 262 das 604 falhas
 * medidas em 07/11/2026 se recuperaram — a vigia já filtra essas, mas uma perda
 * isolada ainda acontece em sessão sadia (mensagem de contato que trocou de
 * device, por exemplo). Cinco perdas em meia hora COM zero legíveis é outra
 * coisa: é a sessão inteira fechada.
 */
export const PERDAS_QUE_CONDENAM = 5;

export interface PlacarDeEntrada {
  /** Ids que chegaram legíveis na janela. */
  legiveis: number;
  /** Ids que falharam e nunca tiveram versão legível na janela. */
  perdidas: number;
  /** O tamanho da janela medida, em minutos. */
  janelaMin: number;
}

/**
 * Contador em baldes de um minuto, podado pela janela.
 *
 * ⚠️ Baldes, e não uma lista de instantes: a instância principal vê ~2 mil
 * mensagens legíveis por dia, e guardar um número por mensagem faria uma lista
 * que só encolhe na poda. São no máximo `janela/60s` entradas, sempre.
 */
class Baldes {
  private por = new Map<number, number>();

  soma(agora: number, janelaMs: number): void {
    const balde = Math.floor(agora / 60_000);
    this.por.set(balde, (this.por.get(balde) ?? 0) + 1);
    const corte = balde - Math.ceil(janelaMs / 60_000);
    for (const k of this.por.keys()) if (k < corte) this.por.delete(k);
  }

  total(agora: number, janelaMs: number): number {
    const corte = Math.floor(agora / 60_000) - Math.ceil(janelaMs / 60_000);
    let n = 0;
    for (const [k, v] of this.por) if (k >= corte) n += v;
    return n;
  }
}

/**
 * Esse JID conta como conversa de gente?
 *
 * `status@broadcast` e `@newsletter` entregam evento sem conteúdo por desenho
 * — status de terceiro e canal não são mensagem perdida. Dos 609 ids vazios
 * medidos, 5 eram status; incluí-los só sujaria o log que existe para alarmar.
 */
export function contaParaVigia(jid: string): boolean {
  if (!jid) return false;
  if (jid === 'status@broadcast') return false;
  if (jid.endsWith('@newsletter')) return false;
  return true;
}

export class VigiaDeDescriptografia {
  /** id → onde e quando a PRIMEIRA falha aconteceu. */
  private pendentes = new Map<string, { jid: string; quando: number }>();

  /**
   * ⛔ O PLACAR, acrescentado em 21/12/2026, e o motivo é um incidente de dez
   * dias. A clínica ficou surda desde 11/12 e ninguém soube até 21/12, embora
   * ESTA classe tivesse registrado 31.652 perdas no log e o alarme de silêncio
   * (`vigia-captura.ts`) tivesse disparado 269 vezes na DM do Thiago.
   *
   * O alarme errava por dizer a verdade pela metade: *"pode ser clínica parada
   * ou captura quebrada — o sistema não sabe distinguir"*. Ele não sabia porque
   * ninguém tinha ligado os dois números. Perda sem nenhum legível ao lado não
   * é clínica parada: é a sessão Signal fechada.
   *
   * Os contadores vivem aqui, e não no alarme, porque é aqui que o evento
   * passa. Alarme que precisa reconstruir o sinal lendo log é o que já existia.
   */
  private legiveis = new Baldes();
  private perdidas = new Baldes();

  constructor(
    private readonly gracaMs = 60_000,
    private readonly teto = 5_000,
    private readonly janelaMs = JANELA_DO_PLACAR_MS,
  ) {}

  /**
   * Quantas entraram e quantas se perderam na janela recente.
   *
   * ⚠️ Conta TODA mensagem legível, inclusive o eco `fromMe` do device da
   * recepção. Isso é de propósito: o eco é o sinal denso — acontece dezenas de
   * vezes por dia útil sem depender de nenhum paciente escrever —, e foi
   * justamente ele que despencou de 82 em 10/12 para 0 em 21/12.
   */
  placar(agora: number): PlacarDeEntrada {
    return {
      legiveis: this.legiveis.total(agora, this.janelaMs),
      perdidas: this.perdidas.total(agora, this.janelaMs),
      janelaMin: Math.round(this.janelaMs / 60_000),
    };
  }

  /**
   * Chegou um evento sem conteúdo para este id.
   *
   * ⛔ A retentativa NÃO renova o prazo. Se cada repetição adiasse o
   * vencimento, uma mensagem que o baileys repete sem parar nunca venceria e
   * nunca seria reportada — perder-se-ia justamente o caso pior, que é o que
   * este vigia existe para enxergar.
   */
  falhou(id: string, jid: string, agora: number): void {
    if (!id || !contaParaVigia(jid)) return;
    if (this.pendentes.has(id)) return;
    while (this.pendentes.size >= this.teto) {
      const maisAntigo = this.pendentes.keys().next().value;
      if (maisAntigo === undefined) break;
      this.pendentes.delete(maisAntigo);
    }
    this.pendentes.set(id, { jid, quando: agora });
  }

  /**
   * Chegou versão legível deste id. Devolve true se havia falha pendente.
   *
   * ⛔ `ehProvaDeVida` separa DUAS coisas que antes eram uma, e a confusão
   * teria matado o alarme (medido em 21/12/2026, antes de ir ao ar).
   *
   * O `messages.upsert` devolve também o que o PRÓPRIO bot acabou de enviar, e
   * o bot fala sem parar: cron, SLA, as próprias cobranças. Esse eco chega
   * legível por construção — o bot não descriptografa o que ele mesmo
   * escreveu. Se contasse como prova, `legiveis` nunca seria zero e
   * `avisoDeSessaoQuebrada` jamais dispararia, num servidor onde a condição
   * estaria permanentemente satisfeita.
   *
   * Prova de vida é mensagem de OUTRA pessoa que abriu. O id continua saindo
   * da lista de pendentes nos dois casos: a contabilidade de recuperação não
   * muda, só o crédito no placar.
   */
  chegou(
    id: string,
    agora: number = Date.now(),
    ehProvaDeVida = true,
  ): boolean {
    if (!id) return false;
    if (ehProvaDeVida) this.legiveis.soma(agora, this.janelaMs);
    return this.pendentes.delete(id);
  }

  /**
   * Remove e devolve o que passou da janela de graça sem versão legível.
   *
   * Varre tudo em vez de parar no primeiro não-vencido: a ordem de inserção
   * só é cronológica se o relógio nunca andar para trás, e `Date.now()` anda.
   * A lista guarda apenas as falhas dos últimos `gracaMs`, então varrer é
   * barato.
   */
  expirados(agora: number): MensagemPerdida[] {
    const fora: MensagemPerdida[] = [];
    for (const [id, p] of this.pendentes) {
      const esperaMs = agora - p.quando;
      if (esperaMs < this.gracaMs) continue;
      fora.push({ id, jid: p.jid, esperaMs });
    }
    for (const p of fora) {
      this.pendentes.delete(p.id);
      this.perdidas.soma(agora, this.janelaMs);
    }
    return fora;
  }

  /** Quantas falhas ainda aguardam retentativa (para teste e diagnóstico). */
  get aguardando(): number {
    return this.pendentes.size;
  }
}

export interface LeituraDaSessao {
  agora: number;
  placar: PlacarDeEntrada;
  /** Quando o último aviso de sessão quebrada saiu para esta instância. */
  ultimoAviso?: number;
  perdasQueCondenam?: number;
  entreAvisosMs?: number;
}

/**
 * A sessão está fechada? Devolve o placar quando sim.
 *
 * ⛔ A condição é perda COM zero legíveis, e as duas metades importam. Só
 * "muitas perdas" não serve: em 07/11/2026 mediu-se 24% de perda numa
 * instância que funcionava — o resto entrava. Zero legíveis sozinho também
 * não serve, porque é indistinguível de clínica fechada, que é exatamente o
 * erro que este módulo existe para não repetir.
 *
 * Juntas, as duas não têm falso positivo por construção: se nada chega, não
 * toca; se o que chega abre, não toca. Só toca quando chegou e não abriu.
 */
export function avisoDeSessaoQuebrada(
  l: LeituraDaSessao,
): PlacarDeEntrada | undefined {
  const minimo = l.perdasQueCondenam ?? PERDAS_QUE_CONDENAM;
  const entre = l.entreAvisosMs ?? ENTRE_AVISOS_DE_SESSAO_MS;
  if (l.placar.legiveis > 0) return undefined;
  if (l.placar.perdidas < minimo) return undefined;
  if (l.ultimoAviso !== undefined && l.agora - l.ultimoAviso < entre) {
    return undefined;
  }
  return l.placar;
}

/**
 * O texto do aviso de sessão quebrada.
 *
 * ⚠️ Diz o número e o conserto. O alarme antigo terminava em "o sistema não
 * sabe distinguir", e um alarme que entrega a dúvida ao humano todo dia vira
 * papel de parede — foram 11 por dia durante um mês.
 */
export function textoDaSessaoQuebrada(
  instancia: string,
  p: PlacarDeEntrada,
): string {
  return (
    `🛑 *WhatsApp surdo* — ${instancia}\n\n` +
    `Nos últimos ${p.janelaMin} min chegaram *${p.perdidas}* mensagens e ` +
    `*nenhuma* descriptografou.\n\n` +
    'Não é clínica parada: as mensagens estão chegando e sendo perdidas na ' +
    'sessão Signal. Quem escreveu não foi atendido e não vai aparecer em ' +
    'lugar nenhum.\n\n' +
    'Conserto: re-parear o número via `/setup`.'
  );
}
