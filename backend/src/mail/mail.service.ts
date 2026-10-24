import {
  Inject,
  Injectable,
  type OnApplicationShutdown,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import {
  createTransport,
  type SMTPSentMessageInfo,
  type SMTPTransportOptions,
  type Transporter,
} from 'nodemailer';
import { mailConfig } from '../config/mail.config.js';

export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
}

// Nodemailer's defaults wait up to 10 minutes on a silent server.
const SMTP_TIMEOUT_MS = 10_000;

@Injectable()
export class MailService implements OnApplicationShutdown {
  private readonly transporter: Transporter<
    SMTPSentMessageInfo,
    SMTPTransportOptions
  >;

  constructor(
    @Inject(mailConfig.KEY)
    private readonly config: ConfigType<typeof mailConfig>,
  ) {
    this.transporter = createTransport({
      host: config.smtpHost,
      port: config.smtpPort,
      // Plain SMTP to Mailpit on loopback; Phase 12 adds the provider's TLS and credentials.
      secure: false,
      connectionTimeout: SMTP_TIMEOUT_MS,
      greetingTimeout: SMTP_TIMEOUT_MS,
      socketTimeout: SMTP_TIMEOUT_MS,
    });
  }

  async send(mail: OutgoingMail): Promise<void> {
    await this.transporter.sendMail({ from: this.config.from, ...mail });
  }

  onApplicationShutdown(): void {
    this.transporter.close();
  }
}
