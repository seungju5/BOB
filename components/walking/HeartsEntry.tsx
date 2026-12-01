'use client';
import Link from 'next/link';
import {useMemo} from 'react';
import {PhoneSteps,type HeartsAction} from '@bapmunna/phone-steps';
import {useFirebaseAccount} from '@/lib/data/firebase';
import {WALKING_SHARING_READY} from '@/lib/walking/availability';
import {createHeartsClient} from '@/lib/hearts/client';
import {createNativeHeartsTransport} from '@/lib/hearts/native';
import {HeartsExperience} from './HeartsExperience';

/**
 * [EN] Entry point for /walking that immediately opens the interactive Warming-i walking experience on web until team sharing is enabled.
 * [KR] /walking 진입점으로, 팀 걸음수 공유 준비 전에도 웹 사용자가 워밍이의 산책 화면을 바로 이용할 수 있게 합니다.
 */
export function HeartsEntry(){
  const account=useFirebaseAccount(WALKING_SHARING_READY);
  const uid=account.user?.verified&&account.profile?account.user.uid:null;
  const transport=useMemo(()=>uid?createHeartsClient(uid):undefined,[uid]);
  if (!WALKING_SHARING_READY) return <HeartsExperience mode="demo"/>;
  return <><HeartsExperience key={uid??'visitor'} mode="web" transport={transport}/>{!uid&&!account.loading?<p className="hearts-account-note">내 기록을 연결하려면 <Link href="/login">밥뭇나 로그인</Link>부터 시작해요.</p>:null}</>;
}
const nativeTransport=createNativeHeartsTransport((action,body)=>PhoneSteps.heartsRequest({action:action as HeartsAction,...(body?{body}:{})}));
export function HeartsNative(){return WALKING_SHARING_READY ? <HeartsExperience mode="native" transport={nativeTransport} embedded/> : null;}
