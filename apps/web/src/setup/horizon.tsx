import { useId } from "react";

export function Horizon() {
  const id = useId();
  const paint = (name: string) => `url(#${id}-${name})`;

  return (
    <svg
      aria-hidden="true"
      className="setup-horizon"
      viewBox="0 0 360 285"
      preserveAspectRatio="xMidYMax slice"
      role="presentation"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <linearGradient id={`${id}-sky`} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="#f8faf6" />
          <stop offset=".12" stopColor="#e9ebf5" />
          <stop offset=".32" stopColor="#c4c5e8" />
          <stop offset=".46" stopColor="#e2c9df" />
          <stop offset=".59" stopColor="#f6d0c6" />
          <stop offset=".74" stopColor="#ffdbad" />
          <stop offset="1" stopColor="#f5c6ab" />
        </linearGradient>
        <radialGradient id={`${id}-glow`}>
          <stop stopColor="#fff2c9" stopOpacity=".9" />
          <stop offset=".45" stopColor="#ffdfb4" stopOpacity=".5" />
          <stop offset="1" stopColor="#ffd5b8" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={`${id}-near`} x1="0" y1="0" x2=".8" y2="1">
          <stop stopColor="#274b59" />
          <stop offset="1" stopColor="#153440" />
        </linearGradient>
        <path
          id={`${id}-star`}
          d="M0-5Q.45-.55 3.8 0Q.45.55 0 5Q-.45.55-3.8 0Q-.45-.55 0-5Z"
        />
        <path
          id={`${id}-cypress`}
          d="M0 0V-6C-5-7-3.6-17-.3-31Q.2-33 .8-30C4-17 5-7 1-6V0Z"
        />
      </defs>

      <path fill={paint("sky")} d="M0 0H360V285H0Z" />
      <ellipse fill={paint("glow")} cx="235" cy="173" rx="132" ry="100" />
      <g fill="#fffdf2">
        <use href={`#${id}-star`} transform="translate(53 103) scale(.7)" />
        <use href={`#${id}-star`} transform="translate(128 75) scale(.9)" />
        <use href={`#${id}-star`} transform="translate(191 111) scale(.55)" />
        <use href={`#${id}-star`} transform="translate(278 82) scale(.8)" />
        <use href={`#${id}-star`} transform="translate(315 121) scale(.5)" />
        <circle cx="87" cy="90" r=".8" />
        <circle cx="166" cy="92" r=".7" />
        <circle cx="240" cy="70" r=".75" />
        <circle cx="298" cy="101" r=".8" />
      </g>

      <g fill="#fff3e7" opacity=".65">
        <path d="M0 131Q30 128 54 131T93 132Q49 134 0 132Z" />
        <path d="M113 146Q139 143 177 146Q145 147 113 146Z" />
        <path d="M251 124Q282 121 310 124Q285 125 251 124Z" />
        <path d="M288 149Q319 145 360 147V149Z" />
        <path d="M17 154Q33 152 57 154Z" />
      </g>
      <circle cx="235" cy="168" r="22" fill="#fff6d9" />
      <path
        fill="#fff1d8"
        opacity=".8"
        d="M184 175Q215 173 260 175T305 176Q238 177 184 175Z"
      />

      <path
        fill="#b5a6c4"
        d="M0 179C32 163 57 170 85 182S133 193 166 183C204 171 218 193 250 188S309 159 360 170V285H0Z"
      />
      <path
        fill="#938fac"
        d="M0 195C38 182 65 185 103 201S161 211 199 199C240 186 263 206 302 190Q335 177 360 181V285H0Z"
      />
      <path
        fill="#688994"
        d="M0 206C47 195 85 209 117 219C160 233 184 218 222 215C278 211 304 184 360 194V285H0Z"
      />

      <g fill="#345965">
        <use
          href={`#${id}-cypress`}
          transform="translate(62 201) scale(.86 1.12)"
        />
        <use
          href={`#${id}-cypress`}
          transform="translate(70 199) scale(.76 .83)"
        />
      </g>
      <g>
        <path fill="#f9f2df" d="M77 179H103V199H77Z" />
        <path fill="#d8d8ce" d="M96 179H103V199H96Z" />
        <path fill="#f9f2df" d="M77 179A13 13 0 0 1 103 179Z" />
        <path
          fill="#becac9"
          d="M90 166Q99 169 98 179H103A13 13 0 0 0 90 166Z"
        />
        <path fill="#385865" d="M88 174L91 170L106 159L109 163L95 175Z" />
        <path
          fill="#f8efdb"
          d="M103.8 159.7L107.4 157L111 162.2L107.5 164.5Z"
        />
        <path fill="#345460" d="M75.5 178H104.5V180.5H75.5Z" />
        <path fill="#47707a" d="M79 184H101V191H79Z" />
        <path
          fill="#ffdb91"
          d="M80 185H83.5V190H80ZM85.5 185H89V190H85.5ZM91 185H94.5V190H91ZM96.5 185H100V190H96.5Z"
        />
        <path fill="#e9e4d6" d="M74 196H106V199H74Z" />
      </g>

      <path
        fill="#426c76"
        d="M0 214C30 209 60 194 90 197C134 199 153 231 201 233C255 235 297 204 360 210V285H0Z"
      />
      <path
        fill="#325965"
        d="M0 232C42 214 87 220 128 235S207 255 254 238C304 220 329 222 360 228V285H0Z"
      />
      <path
        fill={paint("near")}
        d="M0 240C49 228 91 245 132 254C186 266 220 252 265 238C304 226 335 232 360 243V285H0Z"
      />
    </svg>
  );
}
