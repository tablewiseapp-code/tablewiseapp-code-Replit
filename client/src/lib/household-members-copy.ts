import { useI18n } from "@/lib/i18n";

// Invite a user (2026-11-29): household members in Basic Settings and the join page (/join/:token).
const copy = {
  en: {
    title: "Household members",
    intro: "Everyone here shares the Week, Groceries, Home Tasks and household settings. Liked recipes, Imported by me and cooking history stay private to each person.",
    you: "you", creator: "Created the household",
    invite: "Invite a person", inviting: "Making a link…", inviteFailed: "Couldn’t make a link. Try again.",
    inviteReady: "Send this link to the person you invite. It works once, for 7 days.", copy: "Copy link", copied: "Link copied", share: "Send link",
    remove: "Remove", removeConfirm: "Remove {name} from the household? They keep their own recipes and cooking history.",
    leave: "Leave household", leaveConfirm: "Leave this household? You go back to your own Week and settings. Tasks you brought stay with the household.",
    failed: "Something went wrong. Try again.",
    guest: "Sign in to invite people to your household.",
    joinTitle: "Join a household",
    joinIntro: "You’ll share the Week, Groceries, Home Tasks and household settings with everyone in it. Your Home tasks are added to the household. Your liked recipes, imports and cooking history stay yours.",
    joinNote: "Your own Week and settings are kept and come back if you leave.",
    join: "Join household", joining: "Joining…", joinSignIn: "Sign in to join",
    invalid: "This invite link has expired or was already used. Ask for a new one.",
    own: "This is an invite to your own household.",
    in_household: "You’re already in a household. Leave it first in Settings → Household members.",
    has_members: "Others have joined your household. Remove them first to join another one.",
  },
  ru: {
    title: "Участники семьи",
    intro: "Все участники видят одну неделю, список покупок, дела по дому и настройки семьи. Понравившиеся, мои импортированные рецепты и история готовки у каждого свои.",
    you: "вы", creator: "Создатель семьи",
    invite: "Пригласить", inviting: "Создаём ссылку…", inviteFailed: "Не удалось создать ссылку. Попробуйте ещё раз.",
    inviteReady: "Отправьте эту ссылку человеку, которого приглашаете. Она работает один раз, 7 дней.", copy: "Скопировать ссылку", copied: "Ссылка скопирована", share: "Отправить ссылку",
    remove: "Удалить", removeConfirm: "Удалить {name} из семьи? Рецепты и история готовки останутся у этого человека.",
    leave: "Выйти из семьи", leaveConfirm: "Выйти из этой семьи? Вернутся ваша неделя и настройки. Дела, которые вы принесли, останутся в семье.",
    failed: "Что-то пошло не так. Попробуйте ещё раз.",
    guest: "Войдите, чтобы приглашать людей в семью.",
    joinTitle: "Присоединиться к семье",
    joinIntro: "У вас будут общие неделя, список покупок, дела по дому и настройки семьи. Ваши дела по дому добавятся в семью. Понравившиеся рецепты, импорт и история готовки останутся вашими.",
    joinNote: "Ваша неделя и настройки сохранятся и вернутся, если вы выйдете.",
    join: "Присоединиться", joining: "Присоединяемся…", joinSignIn: "Войти, чтобы присоединиться",
    invalid: "Срок ссылки истёк или она уже использована. Попросите новую.",
    own: "Это приглашение в вашу собственную семью.",
    in_household: "Вы уже в семье. Сначала выйдите из неё: Настройки → Участники семьи.",
    has_members: "К вашей семье уже присоединились другие. Сначала удалите их, чтобы перейти в другую.",
  },
  he: {
    title: "בני הבית",
    intro: "כל מי שכאן משתף את השבוע, רשימת הקניות, משימות הבית והגדרות הבית. מתכונים שאהבתם, מתכונים שייבאתם והיסטוריית הבישול נשארים פרטיים לכל אחד.",
    you: "אתם", creator: "יצר/ה את הבית",
    invite: "הזמנת אדם", inviting: "יוצרים קישור…", inviteFailed: "לא ניתן ליצור קישור. נסו שוב.",
    inviteReady: "שלחו את הקישור הזה למי שאתם מזמינים. הוא עובד פעם אחת, למשך 7 ימים.", copy: "העתקת קישור", copied: "הקישור הועתק", share: "שליחת קישור",
    remove: "הסרה", removeConfirm: "להסיר את {name} מהבית? המתכונים והיסטוריית הבישול נשארים אצלו/ה.",
    leave: "יציאה מהבית", leaveConfirm: "לצאת מהבית הזה? השבוע וההגדרות שלכם יחזרו. משימות שהבאתם יישארו בבית.",
    failed: "משהו השתבש. נסו שוב.",
    guest: "היכנסו כדי להזמין אנשים לבית שלכם.",
    joinTitle: "הצטרפות לבית",
    joinIntro: "תשתפו את השבוע, רשימת הקניות, משימות הבית והגדרות הבית עם כל מי שבו. משימות הבית שלכם יתווספו לבית. מתכונים שאהבתם, ייבואים והיסטוריית הבישול נשארים שלכם.",
    joinNote: "השבוע וההגדרות שלכם נשמרים וחוזרים אם תצאו.",
    join: "הצטרפות לבית", joining: "מצטרפים…", joinSignIn: "כניסה כדי להצטרף",
    invalid: "תוקף הקישור פג או שכבר השתמשו בו. בקשו קישור חדש.",
    own: "זו הזמנה לבית שלכם.",
    in_household: "אתם כבר בבית. צאו ממנו קודם בהגדרות → בני הבית.",
    has_members: "אחרים כבר הצטרפו לבית שלכם. הסירו אותם קודם כדי להצטרף לבית אחר.",
  },
};
export type HouseholdMembersCopyKey = keyof typeof copy.en;
export function useHouseholdMembersCopy() {
  const { lang } = useI18n();
  return (key: HouseholdMembersCopyKey, params: Record<string, string> = {}) =>
    (copy[lang as keyof typeof copy] ?? copy.en)[key].replace(/\{(\w+)\}/g, (_, name) => params[name] ?? "");
}
