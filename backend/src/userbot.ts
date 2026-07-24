/**
 * Userbot (GramJS) — un COMPTE UTILISATEUR piloté par le backend.
 *
 * Un bot ne peut pas créer de groupe Telegram ; un compte utilisateur si. Ce
 * service crée un supergroupe, y ajoute le bot factory (en admin), génère un lien
 * d'invitation, et renvoie le chatId (au format bot API, ex. -100123...).
 *
 * Activé seulement si API_ID / API_HASH / TELEGRAM_SESSION sont dans l'.env
 * (voir USERBOT.md). Sinon `createUserbot()` renvoie null et on retombe sur
 * l'auto-bind à l'ajout manuel du bot.
 */
import { TelegramClient, Api } from "telegram";
import { StringSession } from "telegram/sessions/index.js";

export type CreatedGroup = { chatId: bigint; inviteLink: string; title: string };

export class Userbot {
  private readonly client: TelegramClient;

  constructor(apiId: number, apiHash: string, session: string) {
    this.client = new TelegramClient(new StringSession(session), apiId, apiHash, { connectionRetries: 5 });
  }

  async connect() {
    await this.client.connect();
  }
  async disconnect() {
    await this.client.disconnect();
  }

  /**
   * Crée un supergroupe `title`, y ajoute le bot `botUsername` en admin, et
   * renvoie son chatId (format bot API) + un lien d'invitation.
   */
  async createVoteGroup(title: string, botUsername: string): Promise<CreatedGroup> {
    // 1. créer le supergroupe
    const res: any = await this.client.invoke(
      new Api.channels.CreateChannel({ title, about: "Channel de vote", megagroup: true })
    );
    const channel = res.chats[0];
    // chatId "bot API" d'un supergroupe = "-100" + id interne
    const chatId = BigInt("-100" + channel.id.toString());

    // 2. ajouter le bot puis le promouvoir admin (pour qu'il puisse poster/gérer)
    const bot = await this.client.getInputEntity(botUsername);
    await this.client.invoke(new Api.channels.InviteToChannel({ channel, users: [bot] }));
    await this.client.invoke(
      new Api.channels.EditAdmin({
        channel,
        userId: bot,
        adminRights: new Api.ChatAdminRights({
          changeInfo: true,
          postMessages: true,
          editMessages: true,
          deleteMessages: true,
          banUsers: true,
          inviteUsers: true,
          pinMessages: true,
          addAdmins: false,
          anonymous: false,
          manageCall: false,
          other: true,
        }),
        rank: "bot",
      })
    );

    // 3. lien d'invitation joignable
    const inv: any = await this.client.invoke(new Api.messages.ExportChatInvite({ peer: channel }));

    return { chatId, inviteLink: inv.link, title };
  }
}

/** Instancie le userbot si l'.env est configuré, sinon null (mode sans userbot). */
export function createUserbot(): Userbot | null {
  const { API_ID, API_HASH, TELEGRAM_SESSION } = process.env;
  if (!API_ID || !API_HASH || !TELEGRAM_SESSION) return null;
  return new Userbot(Number(API_ID), API_HASH, TELEGRAM_SESSION);
}
