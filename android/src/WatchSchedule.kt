package cn.qdiihelp.mobile

import java.time.ZonedDateTime

// All windows use Beijing time. Outside a window, skip directly to the next one.
fun nextSmartWake(now:ZonedDateTime,finished:Boolean):Long{
    val morning=now.withHour(8).withMinute(0).withSecond(0).withNano(0)
    val evening=morning.plusHours(9)
    val next=now.plusMinutes(15)
    val at=when{
        now.hour<8->morning
        now.hour==8&&!finished&&next.hour==8->next
        now.hour<17->evening
        !finished&&next.toLocalDate()==now.toLocalDate()->next
        else->morning.plusDays(1)
    }
    return at.toInstant().toEpochMilli()
}
