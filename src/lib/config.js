/**
 * 酷狗接口常量（与原项目 api/util/config.json 保持一致）
 */

export const APPID = 1005
export const CLIENTVER = 20489
export const SRCAPPID = 2919
export const APIVER = 20

/**
 * 概念版(lite)客户端身份参数。
 *
 * ⚠️ 实测结论：youth/* 接口族**不需要**这些参数，用标准版 APPID/CLIENTVER
 * 配合 SALT_ANDROID 即可正常调用（听歌领取、月记录、升级奖励均验证通过）。
 * 反而改用 lite 身份 + lite 盐会让 /youth/v1/activity/get_month_vip_record
 * 返回 {"status":0,"error_code":51002}。
 *
 * 这里保留常量仅作参考（概念版客户端原生就是从这套参数发起的），
 * 当前业务代码没有任何地方使用它们。
 */
export const LITE_APPID = 3116
export const LITE_CLIENTVER = 11440
/** 概念版签名盐值。当前未使用，见上面的说明。 */
export const SALT_LITE = 'LnT6xpN3khm36zse0QzvmgTZ3waWdRSA'

/** Android 版签名盐值 */
export const SALT_ANDROID = 'OIlwieks28dk2k092lksi2UIkp'
/** Web 版签名盐值 */
export const SALT_WEB = 'NVPh5oo715z5DIWAeQlhMDsWXXQV4hwt'
/** 通用 sign 盐值 */
export const SALT_SIGN = 'R6snCXJgbCaj9WFRJKefTMIFp0ey6Gza'
/** signKey 盐值 */
export const SALT_SIGN_KEY = '57ae12eb6890223e355ccfcb74edf70d'
/** 设备注册签名盐值 */
export const SALT_REGISTER = '1014'

/** 默认 User-Agent */
export const UA_DEFAULT = 'Android15-1070-11083-46-0-DiscoveryDRADProtocol-wifi'
export const UA_LOGIN = 'Android16-1070-11440-130-0-LOGIN-wifi'
export const UA_REPORT = 'Android13-1070-10566-201-0-ReportPlaySongToServerProtocol-wifi'