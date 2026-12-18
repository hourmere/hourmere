import type { InterfaceLanguage } from '@hourmere/core/language'

interface Words {
  unsubscribe: string
  report: string
  effect: string
  received: string
  incomplete: string
  unavailable: string
  javascript: string
}

export const hostMailControlWords: Record<InterfaceLanguage, Words> = {
  en: {
    unsubscribe: 'Unsubscribe from this organization’s host messages',
    report: 'Report abuse',
    effect:
      'Unsubscribing or reporting stops custom messages from this organization across all bookings. You’ll still receive essential booking notices.',
    received: 'Request received. If the link was valid, we’ve applied your choice.',
    incomplete: 'Open the complete link in your email.',
    unavailable: 'We couldn’t process this request. Please try again in a minute.',
    javascript: 'Enable JavaScript to use this private link.',
  },
  'zh-CN': {
    unsubscribe: '退订此组织的主持人消息',
    report: '举报滥用',
    effect:
      '退订或举报后，你将不再收到该组织针对任何预约发送的自定义消息。必要的预约通知仍会正常发送。',
    received: '已收到请求。如果链接有效，你的选择已生效。',
    incomplete: '请打开邮件中的完整链接。',
    unavailable: '暂时无法处理请求，请稍等一分钟后重试。',
    javascript: '请启用 JavaScript 以使用此私人链接。',
  },
  de: {
    unsubscribe: 'Nachrichten von Gastgebern dieser Organisation abbestellen',
    report: 'Missbrauch melden',
    effect:
      'Wenn du dich abmeldest oder Missbrauch meldest, erhältst du für keine Buchung mehr persönliche Nachrichten dieser Organisation. Wichtige Buchungsmitteilungen erhältst du weiterhin.',
    received: 'Anfrage erhalten. Wenn der Link gültig war, ist deine Auswahl jetzt wirksam.',
    incomplete: 'Öffne den vollständigen Link aus deiner E-Mail.',
    unavailable:
      'Die Anfrage konnte nicht verarbeitet werden. Bitte versuche es in einer Minute erneut.',
    javascript: 'Aktiviere JavaScript, um diesen privaten Link zu verwenden.',
  },
  fr: {
    unsubscribe: 'Se désabonner des messages des hôtes de cette organisation',
    report: 'Signaler un abus',
    effect:
      'En vous désabonnant ou en signalant un abus, vous bloquez les messages personnalisés de cette organisation pour toutes vos réservations. Vous recevrez toujours les notifications essentielles.',
    received: 'Demande reçue. Si le lien était valide, votre choix a été pris en compte.',
    incomplete: 'Ouvrez le lien complet figurant dans votre e-mail.',
    unavailable: 'Impossible de traiter la demande. Réessayez dans une minute.',
    javascript: 'Activez JavaScript pour utiliser ce lien privé.',
  },
  es: {
    unsubscribe: 'Dejar de recibir mensajes de los anfitriones de esta organización',
    report: 'Denunciar abuso',
    effect:
      'Si cancelas la suscripción o denuncias un abuso, dejarás de recibir mensajes personalizados de esta organización para todas tus reservas. Seguirás recibiendo los avisos esenciales.',
    received: 'Solicitud recibida. Si el enlace era válido, hemos aplicado tu elección.',
    incomplete: 'Abre el enlace completo del correo.',
    unavailable: 'No se pudo procesar la solicitud. Vuelve a intentarlo en un minuto.',
    javascript: 'Activa JavaScript para usar este enlace privado.',
  },
  'pt-BR': {
    unsubscribe: 'Cancelar mensagens dos anfitriões desta organização',
    report: 'Denunciar abuso',
    effect:
      'Ao cancelar a inscrição ou denunciar abuso, você deixa de receber mensagens personalizadas desta organização para todas as reservas. Os avisos essenciais de reserva continuam.',
    received: 'Solicitação recebida. Se o link era válido, sua escolha já está em vigor.',
    incomplete: 'Abra o link completo no seu e-mail.',
    unavailable: 'Não foi possível processar a solicitação. Tente novamente em um minuto.',
    javascript: 'Ative o JavaScript para usar este link privado.',
  },
}
