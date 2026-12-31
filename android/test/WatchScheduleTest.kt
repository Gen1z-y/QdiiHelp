package cn.qdiihelp.mobile

import java.time.ZonedDateTime

fun main(){
    fun verify(time:String,expected:String,finished:Boolean=false){
        val now=ZonedDateTime.parse("2026-12-30T"+time+":00+08:00")
        check(nextSmartWake(now,finished)==ZonedDateTime.parse("2026-12-"+expected+":00+08:00").toInstant().toEpochMilli())
    }
    verify("00:01","30T08:00")
    verify("08:10","30T08:25")
    verify("08:10","30T17:00",true)
    verify("08:50","30T17:00")
    verify("16:59","30T17:00")
    verify("17:00","30T17:15")
    verify("19:30","31T08:00",true)
    verify("23:55","31T08:00")
    println("唤醒窗口测试通过")
}
